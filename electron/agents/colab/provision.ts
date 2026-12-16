import {
  COLAB_TIERS,
  type ColabBootPhase,
  type ColabContext,
  type ColabTier,
} from "../../../shared/colab-gpu";
import { runExecutable, spawnExecutable } from "../../platform/executables";
import { stopProcessTree } from "../../platform/terminate";
import {
  phaseFromProvisionLine,
  REMOTE_PROVISION_SCRIPT,
} from "./remote-script";
import { colabSshBaseArgs, findSshBinary, sleepAbortable } from "./tunnel";

const STATUS_TIMEOUT_MS = 20_000;
const ALLOC_TIMEOUT_MS = 60_000;
const ALLOC_RETRY_DELAYS_MS = [30_000, 45_000, 60_000, 90_000, 120_000];
const MAX_SSH_PROVISION_TRIES = 3;

const HARD_ALLOC_STOP =
  /Allocation refused|precondition failed|Backend rejected|TooManyAssignmentsError|Too Many Requests|Unauthorized|Forbidden|not entitled|no quota|insufficient|invalid_grant|token.*expired|HTTP[^0-9]*(401|403|429)/i;
const TRANSIENT_ALLOC_ERR =
  /Service\s*Unavailable|503|502|504|ReadTimeout|timed out|Temporary|capacity|Resource\s*Exhausted/i;
export const NO_SESSION_PATTERN = /not found|no active sessions|does not exist/i;

export interface ProvisionCallbacks {
  onPhase: (phase: ColabBootPhase, label: string) => void;
  onLog: (line: string) => void;
  lastLog: () => string | undefined;
}

export function cleanCliText(raw: string): string {
  return raw
    .split(/\r?\n/)
    .filter((line) => !/^[╭│╰]/.test(line.trim()))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

function shellArg(value: string): string {
  return `'${value.replace(/'/g, "'\\''")}'`;
}

async function sessionExists(
  cliPath: string,
  session: string,
  signal: AbortSignal,
): Promise<boolean> {
  const run = await runExecutable(
    cliPath,
    ["status", "-s", session],
    STATUS_TIMEOUT_MS,
    signal,
  );
  const combined = `${run.stdout}\n${run.output}`;
  return run.code === 0 && !NO_SESSION_PATTERN.test(combined);
}

function allocateOnce(
  cliPath: string,
  session: string,
  signal: AbortSignal,
): Promise<{ code: number | null; stdout: string; output: string }> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Error("Cancelled."));
    const child = spawnExecutable(
      cliPath,
      ["new", "-s", session, "--gpu", "G4"],
      {
        // Disable colab-cli's burst retries so Relay controls backoff cleanly.
        env: { ...process.env, COLAB_CLI_ASSIGN_RETRIES: "0" },
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
        detached: process.platform !== "win32",
      },
    );
    let stdout = "";
    let output = "";
    const stop = () => void stopProcessTree(child).catch(() => {});
    const timer = setTimeout(stop, ALLOC_TIMEOUT_MS);
    signal.addEventListener("abort", stop, { once: true });
    child.stdout?.on("data", (chunk: Buffer) => {
      const text = chunk.toString();
      stdout += text;
      output = (output + text).slice(-10_000);
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      output = (output + chunk.toString()).slice(-10_000);
    });
    child.once("error", (err) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      reject(err);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      if (signal.aborted) return reject(new Error("Cancelled."));
      resolve({ code, stdout, output });
    });
  });
}

/** Allocates a Colab G4 session (or reuses an active one), backing off on 503 capacity errors. */
export async function ensureG4Session(
  cliPath: string,
  session: string,
  signal: AbortSignal,
  cb: ProvisionCallbacks,
): Promise<void> {
  if (await sessionExists(cliPath, session, signal)) {
    cb.onLog(`[colab] Reusing active G4 session '${session}'.`);
    return;
  }

  const baseDelayOverride = Number(process.env.COLAB_RETRY_BASE_MS || "0");
  let attempt = 1;
  while (true) {
    cb.onLog(`[colab] Allocating G4 session '${session}' (attempt #${attempt})…`);
    const run = await allocateOnce(cliPath, session, signal);
    const cleaned = cleanCliText(`${run.stdout}\n${run.output}`);

    if (
      run.code === 0 &&
      !/Error:|Traceback|Service Unavailable|Allocation refused|Backend rejected/i.test(
        cleaned,
      )
    ) {
      cb.onLog(`[colab] Allocated G4 session '${session}'.`);
      return;
    }

    if (HARD_ALLOC_STOP.test(cleaned)) {
      throw new Error(`Colab rejected G4 allocation: ${cleaned.slice(0, 220)}`);
    }

    if (TRANSIENT_ALLOC_ERR.test(cleaned)) {
      const delay =
        baseDelayOverride > 0
          ? baseDelayOverride
          : ALLOC_RETRY_DELAYS_MS[
              Math.min(attempt - 1, ALLOC_RETRY_DELAYS_MS.length - 1)
            ];
      cb.onPhase(
        "allocating",
        `G4 busy (503) — retrying (#${attempt + 1}) in ${Math.round(delay / 1000)}s…`,
      );
      cb.onLog(`[colab] G4 busy; waiting ${Math.round(delay / 1000)}s…`);
      await sleepAbortable(delay, signal);
      attempt += 1;
      continue;
    }

    throw new Error(
      cleaned.slice(0, 240) || "Failed to allocate Google Colab G4 session.",
    );
  }
}

function execRemoteScript(
  sshBin: string,
  args: string[],
  signal: AbortSignal,
  cb: ProvisionCallbacks,
): Promise<number | null> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Error("Cancelled."));
    const child = spawnExecutable(sshBin, args, {
      env: process.env,
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      detached: process.platform !== "win32",
    });

    const stop = () => void stopProcessTree(child).catch(() => {});
    signal.addEventListener("abort", stop, { once: true });

    const handleChunk = (chunk: Buffer) => {
      for (const raw of chunk.toString().split(/\r?\n/)) {
        const line = raw.trim();
        if (!line) continue;
        const phase = phaseFromProvisionLine(line);
        if (phase) cb.onPhase(phase.phase, phase.label);
        cb.onLog(line);
      }
    };

    child.stdout?.on("data", handleChunk);
    child.stderr?.on("data", handleChunk);
    child.once("error", (err) => {
      signal.removeEventListener("abort", stop);
      reject(err);
    });
    child.once("close", (code) => {
      signal.removeEventListener("abort", stop);
      if (signal.aborted) return reject(new Error("Cancelled."));
      resolve(code);
    });
    child.stdin?.end(REMOTE_PROVISION_SCRIPT);
  });
}

/** Streams the pinned Maya/GLM-5.3 provisioning script to the Colab G4 VM over SSH. */
export async function runRemoteProvision({
  cliPath,
  keyPath,
  session,
  tier,
  context,
  signal,
  cb,
}: {
  cliPath: string;
  keyPath: string;
  session: string;
  tier: ColabTier;
  context: ColabContext;
  signal: AbortSignal;
  cb: ProvisionCallbacks;
}): Promise<void> {
  const sshBin = await findSshBinary();
  const tierInfo = COLAB_TIERS[tier];
  const remoteCmd = [
    "bash -s --",
    shellArg(tierInfo.hfRepo),
    shellArg(tierInfo.modelDir),
    shellArg(String(context)),
    shellArg(tierInfo.specMinP),
    shellArg(tier),
  ].join(" ");
  const args = [
    ...colabSshBaseArgs(cliPath, session, keyPath),
    "root@colab",
    remoteCmd,
  ];

  for (let attempt = 1; attempt <= MAX_SSH_PROVISION_TRIES; attempt += 1) {
    const code = await execRemoteScript(sshBin, args, signal, cb);
    if (code === 0) return;
    if (code === 42) {
      throw new Error(cb.lastLog() || "Remote Colab G4 provisioning failed.");
    }
    if (attempt < MAX_SSH_PROVISION_TRIES) {
      cb.onLog(
        `[ssh] Provisioning interrupted (exit ${code ?? "signal"}), reconnecting (${attempt}/${MAX_SSH_PROVISION_TRIES})…`,
      );
      await sleepAbortable(attempt * 2000, signal);
    }
  }
  throw new Error("Could not complete SSH provisioning on Colab G4.");
}
