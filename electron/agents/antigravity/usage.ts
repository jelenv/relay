import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Readable } from "node:stream";
import { z } from "zod";
import { compareVersions, parseVersion } from "../../../shared/agent-updates";
import {
  antigravityPoolForWindow,
  SESSION_MS,
  WEEK_MS,
  type ProviderUsage,
  type UsageWindow,
} from "../../../shared/provider-usage";
import { spawnExecutable } from "../../platform/executables";
import { stopProcessTree } from "../../platform/terminate";
import {
  loginFingerprint,
  readSavedLogin,
  readSavedLoginSnapshot,
  usesGoogleSignIn,
} from "./account";
import {
  antigravityRoot,
  currentAntigravity,
  type InstalledAntigravity,
} from "./install";

/** The first Antigravity CLI release with `agy usage --json`. */
const MIN_USAGE_VERSION = "1.5.22";

const PROBE_TIMEOUT_MS = 25_000;
const KILL_GRACE_MS = 2_000;
const MAX_STDOUT_BYTES = 256 * 1024;
const MAX_STDERR_BYTES = 16 * 1024;
const USAGE_HOME_DIR = "usage-home";

const SIGN_IN_MESSAGE = "Sign in with Google to see Antigravity limits.";
const GOOGLE_ONLY_MESSAGE = "Antigravity usage needs a Google sign-in.";
const NOT_INSTALLED_MESSAGE =
  "Set Antigravity up in Settings → Agents to see limits.";
const UPDATE_MESSAGE = `Update Antigravity to ${MIN_USAGE_VERSION} or newer to see limits.`;
const FAILED_MESSAGE =
  "Couldn't read Antigravity limits. Refresh to try again.";
const EMPTY_MESSAGE = "Antigravity did not report usable quota windows.";

const STRIPPED_ENV_KEYS = new Set([
  "HOME",
  "USERPROFILE",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "GOOGLE_CLOUD_PROJECT",
  "GOOGLE_CLOUD_LOCATION",
  "GOOGLE_CLOUD_QUOTA_PROJECT",
  "GOOGLE_GENAI_USE_VERTEXAI",
  "GOOGLE_GEMINI_BASE_URL",
  "GCLOUD_PROJECT",
  "CLOUDSDK_CORE_PROJECT",
  "GEMINI_HOME",
  "AGY_CLI_DISABLE_AUTO_UPDATE",
  "AGY_CLI_FORCE_FILE_TOKEN_STORAGE",
  "ELECTRON_RUN_AS_NODE",
  "CHROME_CRASHPAD_PIPE_NAME",
]);

const usageBucketSchema = z.object({
  id: z.string().min(1),
  name: z.string().optional(),
  window: z.string().optional(),
  disabled: z.boolean().optional(),
  remaining_fraction: z.number().optional(),
  reset_time: z.string().optional(),
});

const usageGroupSchema = z.object({
  name: z.string().optional(),
  buckets: z.array(usageBucketSchema).optional(),
});

const usageOutputSchema = z.object({
  status: z.string(),
  command: z.object({
    name: z.literal("usage"),
    data: z.object({
      groups: z.array(usageGroupSchema),
    }),
  }),
});

interface UsageCommandResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

const unavailable = (message: string): ProviderUsage => ({
  provider: "antigravity",
  windows: [],
  message,
});

const usageTokenPath = (usageHome: string) =>
  join(usageHome, ".gemini", "antigravity-cli", "antigravity-oauth-token");

/**
 * Maps `agy usage --json` stdout into Relay windows. Returns `null` when the
 * output isn't a successful usage payload (as opposed to an empty quota list).
 */
export function mapAntigravityUsage(stdout: string): UsageWindow[] | null {
  let raw: unknown;
  try {
    raw = JSON.parse(stdout.trim());
  } catch {
    return null;
  }
  const parsed = usageOutputSchema.safeParse(raw);
  if (!parsed.success || parsed.data.status !== "SUCCESS") return null;

  const windows: UsageWindow[] = [];
  for (const group of parsed.data.command.data.groups) {
    const buckets = group.buckets ?? [];
    const weekly = buckets.find((b) => b.window === "weekly" && !b.disabled);
    for (const bucket of buckets) {
      if (bucket.window !== "5h" && bucket.window !== "weekly") continue;
      // A spent week turns its pool's 5h bucket off with a stale fraction:
      // nothing runs on that pool until the week resets.
      const blockedByWeek = bucket.disabled && bucket.window === "5h";
      if (bucket.disabled && !blockedByWeek) continue;
      if (!blockedByWeek && bucket.remaining_fraction === undefined) continue;
      const kind = bucket.window === "weekly" ? "weekly" : "session";
      const pool = antigravityPoolForWindow(bucket.id);
      const family =
        pool?.name ?? (group.name?.trim() || bucket.name?.trim() || bucket.id);
      const remaining = blockedByWeek
        ? 0
        : Math.max(0, Math.min(1, bucket.remaining_fraction ?? 0));
      const reset = Date.parse(
        (blockedByWeek ? weekly?.reset_time : bucket.reset_time) ?? "",
      );
      // Untouched buckets report the Unix epoch or a rolling reset; leave unset.
      const resetsAt =
        Number.isFinite(reset) && reset > 0 && remaining < 1 ? reset : null;
      windows.push({
        id: bucket.id,
        label: `${family} · ${kind === "session" ? "5h" : "Weekly"}`,
        kind,
        usedPercent: (1 - remaining) * 100,
        resetsAt,
        periodMs: kind === "session" ? SESSION_MS : WEEK_MS,
      });
    }
  }

  return windows.sort((a, b) => {
    const rankDiff =
      (antigravityPoolForWindow(a.id)?.rank ?? 2) -
      (antigravityPoolForWindow(b.id)?.rank ?? 2);
    return rankDiff || a.periodMs - b.periodMs;
  });
}

function usageEnv(
  usageHome: string,
  baseEnv: NodeJS.ProcessEnv,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value !== undefined && !STRIPPED_ENV_KEYS.has(key.toUpperCase()))
      env[key] = value;
  }
  env.HOME = usageHome;
  env.USERPROFILE = usageHome;
  env.AGY_CLI_FORCE_FILE_TOKEN_STORAGE = "1";
  env.AGY_CLI_DISABLE_AUTO_UPDATE = "true";
  return env;
}

function captureStream(stream: Readable | null, limit: number) {
  const chunks: Buffer[] = [];
  let total = 0;
  stream?.on("data", (chunk: Buffer) => {
    const room = limit - total;
    if (room <= 0) return;
    const slice = chunk.byteLength > room ? chunk.subarray(0, room) : chunk;
    chunks.push(slice);
    total += slice.byteLength;
  });
  return () => Buffer.concat(chunks).toString("utf8");
}

function runUsageCli(
  cli: InstalledAntigravity,
  usageHome: string,
  env: Record<string, string>,
  timeoutMs: number,
): Promise<UsageCommandResult> {
  return new Promise((resolve) => {
    const child = spawnExecutable(
      cli.command,
      [...cli.args, "usage", "--json"],
      {
        cwd: usageHome,
        env,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
        detached: process.platform !== "win32",
      },
    );
    const stdout = captureStream(child.stdout, MAX_STDOUT_BYTES);
    const stderr = captureStream(child.stderr, MAX_STDERR_BYTES);
    let timedOut = false;
    let settled = false;
    let stopping: Promise<void> | undefined;
    let grace: ReturnType<typeof setTimeout> | undefined;

    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (grace) clearTimeout(grace);
      resolve({ code, stdout: stdout(), stderr: stderr(), timedOut });
    };

    const timer = setTimeout(() => {
      timedOut = true;
      stopping ??= stopProcessTree(child).catch(() => {});
      void stopping.then(() => {
        // Resolve even if a grandchild still holds stdout open after the kill.
        grace = setTimeout(() => finish(null), KILL_GRACE_MS);
        grace.unref();
      });
    }, timeoutMs);

    child.once("error", () => finish(null));
    child.once("close", async (code) => {
      clearTimeout(timer);
      await stopping;
      finish(code);
    });
  });
}

function failureMessage(result: UsageCommandResult): ProviderUsage {
  if (result.timedOut) return unavailable(FAILED_MESSAGE);
  if (
    /please sign in|authentication required|oauth session expired|revoked/i.test(
      result.stderr,
    )
  ) {
    return unavailable(SIGN_IN_MESSAGE);
  }
  if (/unexpected argument ["']?usage["']?/i.test(result.stderr))
    return unavailable(UPDATE_MESSAGE);
  return unavailable(FAILED_MESSAGE);
}

/**
 * Runs `agy usage --json` in a private home (`persistentHome` when configured
 * so the CLI keeps a stable installation ID across reads, else a temp dir).
 * The copied OAuth token is always removed once the check ends.
 */
async function runIsolatedProbe(
  cli: InstalledAntigravity,
  tokenBytes: Buffer,
  {
    persistentHome,
    baseEnv,
    timeoutMs,
  }: {
    persistentHome?: string;
    baseEnv: NodeJS.ProcessEnv;
    timeoutMs: number;
  },
) {
  const usageHome =
    persistentHome ??
    (await mkdtemp(join(tmpdir(), "relay-antigravity-usage-")));
  const copied = usageTokenPath(usageHome);
  try {
    await mkdir(dirname(copied), { recursive: true, mode: 0o700 });
    // Unlink first so a fresh 0o600 file is created even in a reused home.
    await rm(copied, { force: true }).catch(() => {});
    await writeFile(copied, tokenBytes, { mode: 0o600 });
    return await runUsageCli(
      cli,
      usageHome,
      usageEnv(usageHome, baseEnv),
      timeoutMs,
    );
  } finally {
    await rm(copied, { force: true }).catch(() => {});
    if (!persistentHome)
      await rm(usageHome, { recursive: true, force: true }).catch(() => {});
  }
}

/** The read or sweep last queued on each persistent usage home. */
const homeQueue = new Map<string, Promise<unknown>>();

/**
 * Runs `job` once every earlier job on `usageHome` has ended. Reads share the
 * home's one token path, so one ending deletes the token another is using.
 */
function oneAtATime<T>(usageHome: string, job: () => Promise<T>): Promise<T> {
  const before = homeQueue.get(usageHome) ?? Promise.resolve();
  const run = before.catch(() => {}).then(job);
  const settled = run.catch(() => {});
  homeQueue.set(usageHome, settled);
  void settled.then(() => {
    if (homeQueue.get(usageHome) === settled) homeQueue.delete(usageHome);
  });
  return run;
}

/** Removes any copied usage tokens left behind if Relay exited mid-read. */
export async function sweepAntigravityUsageTokens(root: string) {
  const base = join(root, USAGE_HOME_DIR);
  const entries = await readdir(base).catch(() => [] as string[]);
  await Promise.all(
    entries.map((entry) => {
      const usageHome = join(base, entry);
      return oneAtATime(usageHome, () =>
        rm(usageTokenPath(usageHome), { force: true }).catch(() => {}),
      );
    }),
  );
}

/** Reads limits for one Antigravity profile through the official `agy usage --json` CLI. */
export async function probeAntigravityUsage(
  home: string,
  {
    installed = () => currentAntigravity().catch(() => undefined),
    usageHome,
    baseEnv = process.env,
    timeoutMs = PROBE_TIMEOUT_MS,
  }: {
    installed?: () => Promise<InstalledAntigravity | undefined>;
    usageHome?: string;
    baseEnv?: NodeJS.ProcessEnv;
    timeoutMs?: number;
  } = {},
): Promise<ProviderUsage> {
  try {
    if (!(await usesGoogleSignIn(home)))
      return unavailable(GOOGLE_ONLY_MESSAGE);
    const cli = await installed();
    if (!cli) return unavailable(NOT_INSTALLED_MESSAGE);
    const parsedVersion = parseVersion(cli.version);
    if (
      parsedVersion &&
      compareVersions(parsedVersion, MIN_USAGE_VERSION) < 0
    ) {
      return unavailable(UPDATE_MESSAGE);
    }

    for (let attempt = 0; attempt < 2; attempt++) {
      const snapshot = await readSavedLoginSnapshot(home);
      if (!snapshot) return unavailable(SIGN_IN_MESSAGE);
      const fingerprint = loginFingerprint(snapshot.login);

      const probe = () =>
        runIsolatedProbe(cli, snapshot.bytes, {
          persistentHome: usageHome,
          baseEnv,
          timeoutMs,
        });
      const result = usageHome
        ? await oneAtATime(usageHome, probe)
        : await probe();

      const after = await readSavedLogin(home);
      if (!after) return unavailable(SIGN_IN_MESSAGE);
      if (loginFingerprint(after) !== fingerprint) {
        if (attempt === 0) continue;
        return unavailable(FAILED_MESSAGE);
      }

      if (result.timedOut || result.code !== 0) return failureMessage(result);
      const windows = mapAntigravityUsage(result.stdout);
      if (windows === null) return unavailable(FAILED_MESSAGE);
      if (!windows.length) return unavailable(EMPTY_MESSAGE);
      return {
        provider: "antigravity",
        windows: windows.slice(0, 16),
        message: null,
      };
    }
  } catch {
    return unavailable(FAILED_MESSAGE);
  }
  return unavailable(FAILED_MESSAGE);
}

export function readAntigravityUsage(
  home: string,
  account: string,
): Promise<ProviderUsage> {
  const root = antigravityRoot();
  const safeAccount = account.replace(/[^a-z0-9-]/gi, "_");
  const usageHome = root ? join(root, USAGE_HOME_DIR, safeAccount) : undefined;
  return probeAntigravityUsage(home, { usageHome });
}
