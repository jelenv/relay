import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { SYSTEM_ACCOUNT } from "../../../shared/agent-accounts";
import { compareVersions, parseVersion } from "../../../shared/agent-updates";
import {
  SESSION_MS,
  WEEK_MS,
  type ProviderUsage,
  type UsageWindow,
} from "../../../shared/provider-usage";
import { spawnExecutable } from "../../platform/executables";
import { stopProcessTree } from "../../platform/terminate";
import { profileDir, usualHome } from "../accounts/profiles";
import {
  antigravityTokenFile,
  loginFingerprint,
  parseSavedLogin,
  readSavedLogin,
  usesGoogleSignIn,
} from "./account";
import { currentAntigravity, type InstalledAntigravity } from "./install";

/** The first Antigravity CLI release with `agy usage --json`. */
export const ANTIGRAVITY_USAGE_MIN_VERSION = "1.5.22";

const PROBE_TIMEOUT_MS = 30_000;
const KILL_GRACE_MS = 2_000;
const MAX_STDOUT_BYTES = 256 * 1024;
const MAX_STDERR_BYTES = 16 * 1024;

const SIGN_IN_MESSAGE = "Sign in with Google to see Antigravity limits.";
const GOOGLE_ONLY_MESSAGE = "Antigravity usage needs a Google sign-in.";
const NOT_INSTALLED_MESSAGE =
  "Set Antigravity up in Settings → Agents to see limits.";
const UPDATE_MESSAGE = `Update Antigravity to ${ANTIGRAVITY_USAGE_MIN_VERSION} or newer to see limits.`;
const FAILED_MESSAGE =
  "Couldn't read Antigravity limits. Refresh to try again.";
const EMPTY_MESSAGE = "Antigravity did not report usable quota windows.";

const STRIPPED_ENV_KEYS = new Set([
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

export interface UsageCommandResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export type RunUsageCommand = (
  cli: InstalledAntigravity,
  home: string,
  env: Record<string, string>,
) => Promise<UsageCommandResult>;

const unavailable = (message: string): ProviderUsage => ({
  provider: "antigravity",
  windows: [],
  message,
});

function bucketFamily(
  id: string,
  groupName: string | undefined,
  bucketName: string | undefined,
) {
  if (id.startsWith("gemini-")) return "Gemini";
  if (id.startsWith("3p-")) return "Claude & GPT";
  return groupName?.trim() || bucketName?.trim() || id;
}

function poolRank(id: string) {
  if (id.startsWith("gemini-")) return 0;
  if (id.startsWith("3p-")) return 1;
  return 2;
}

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
    for (const bucket of group.buckets ?? []) {
      if (bucket.disabled || bucket.remaining_fraction === undefined) continue;
      if (bucket.window !== "5h" && bucket.window !== "weekly") continue;
      const kind = bucket.window === "weekly" ? "weekly" : "session";
      const family = bucketFamily(bucket.id, group.name, bucket.name);
      const remaining = Math.max(0, Math.min(1, bucket.remaining_fraction));
      const reset = Date.parse(bucket.reset_time ?? "");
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
    const rankDiff = poolRank(a.id ?? "") - poolRank(b.id ?? "");
    if (rankDiff !== 0) return rankDiff;
    return a.periodMs - b.periodMs;
  });
}

/**
 * Isolated environment for `agy usage --json`: `agy usage` ignores GEMINI_HOME
 * and reads `$HOME/.gemini/antigravity-cli/antigravity-oauth-token`, so each
 * read runs in a temporary home with only the profile's copied token.
 */
export function antigravityUsageEnv(
  usageHome: string,
  baseEnv: NodeJS.ProcessEnv = process.env,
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

function appendCapped(
  chunks: Buffer[],
  bytes: { total: number },
  chunk: Buffer,
  limit: number,
) {
  const room = limit - bytes.total;
  if (room <= 0) return;
  const slice = chunk.byteLength > room ? chunk.subarray(0, room) : chunk;
  chunks.push(slice);
  bytes.total += slice.byteLength;
}

/** Runs `agy usage --json` in `usageHome`, killing the process tree on timeout. */
export function runAntigravityUsage(
  cli: InstalledAntigravity,
  usageHome: string,
  env: Record<string, string>,
  timeoutMs = PROBE_TIMEOUT_MS,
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
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    const stdoutBytes = { total: 0 };
    const stderrBytes = { total: 0 };
    let timedOut = false;
    let settled = false;
    let stopping: Promise<void> | undefined;
    let grace: ReturnType<typeof setTimeout> | undefined;

    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (grace) clearTimeout(grace);
      resolve({
        code,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
        timedOut,
      });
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

    child.stdout?.on("data", (chunk: Buffer) =>
      appendCapped(stdoutChunks, stdoutBytes, chunk, MAX_STDOUT_BYTES),
    );
    child.stderr?.on("data", (chunk: Buffer) =>
      appendCapped(stderrChunks, stderrBytes, chunk, MAX_STDERR_BYTES),
    );
    child.once("error", () => finish(null));
    child.once("close", async (code) => {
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

async function runIsolatedProbe(
  cli: InstalledAntigravity,
  tokenBytes: Buffer,
  run: RunUsageCommand,
  baseEnv: NodeJS.ProcessEnv,
) {
  const usageHome = await mkdtemp(join(tmpdir(), "relay-antigravity-usage-"));
  const tokenDir = join(usageHome, ".gemini", "antigravity-cli");
  const copied = join(tokenDir, "antigravity-oauth-token");
  try {
    await mkdir(tokenDir, { recursive: true, mode: 0o700 });
    await writeFile(copied, tokenBytes, { mode: 0o600 });
    if (process.platform !== "win32") await chmod(copied, 0o600);
    return await run(cli, usageHome, antigravityUsageEnv(usageHome, baseEnv));
  } finally {
    await rm(copied, { force: true }).catch(() => {});
    await rm(usageHome, { recursive: true, force: true }).catch(() => {});
  }
}

async function readTokenSnapshot(home: string) {
  const bytes = await readFile(antigravityTokenFile(home)).catch(
    () => undefined,
  );
  if (!bytes || bytes.byteLength > 64_000) return undefined;
  const login = parseSavedLogin(bytes.toString("utf8"));
  if (!login) return undefined;
  return { bytes, fingerprint: loginFingerprint(login) };
}

export interface AntigravityUsageDeps {
  installed?: () => Promise<InstalledAntigravity | undefined>;
  run?: RunUsageCommand;
  baseEnv?: NodeJS.ProcessEnv;
}

/** Reads limits for one Antigravity profile through the official `agy usage --json` CLI. */
export function createAntigravityUsageReader(
  home: string,
  {
    installed = () => currentAntigravity().catch(() => undefined),
    run = runAntigravityUsage,
    baseEnv = process.env,
  }: AntigravityUsageDeps = {},
) {
  return async (): Promise<ProviderUsage> => {
    try {
      if (!(await usesGoogleSignIn(home)))
        return unavailable(GOOGLE_ONLY_MESSAGE);
      const cli = await installed();
      if (!cli) return unavailable(NOT_INSTALLED_MESSAGE);
      const parsedVersion = parseVersion(cli.version);
      if (
        parsedVersion &&
        compareVersions(parsedVersion, ANTIGRAVITY_USAGE_MIN_VERSION) < 0
      ) {
        return unavailable(UPDATE_MESSAGE);
      }

      for (let attempt = 0; attempt < 2; attempt++) {
        const snapshot = await readTokenSnapshot(home);
        if (!snapshot) return unavailable(SIGN_IN_MESSAGE);

        const result = await runIsolatedProbe(
          cli,
          snapshot.bytes,
          run,
          baseEnv,
        );

        const after = await readSavedLogin(home);
        if (!after) return unavailable(SIGN_IN_MESSAGE);
        if (loginFingerprint(after) !== snapshot.fingerprint) {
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
      return unavailable(FAILED_MESSAGE);
    } catch {
      return unavailable(FAILED_MESSAGE);
    }
  };
}

export function readAntigravityUsage(account: string): Promise<ProviderUsage> {
  const home =
    account === SYSTEM_ACCOUNT
      ? usualHome("antigravity")
      : profileDir("antigravity", account);
  return createAntigravityUsageReader(home)();
}
