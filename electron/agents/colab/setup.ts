import { randomUUID } from "node:crypto";
import type { ChildProcess } from "node:child_process";
import type {
  ColabSetupState,
  ColabSignInRequest,
  ColabSignInResult,
} from "../../../shared/colab-gpu";
import { runExecutable, spawnExecutable } from "../../platform/executables";
import { stopProcessTree } from "../../platform/terminate";
import {
  extractColabAuthUrl,
  findColabCli,
  findColabInstaller,
  outputLooksSignedOut,
  parseColabUsage,
  parseColabVersion,
} from "./cli";

const PROBE_TIMEOUT_MS = 20_000;
const VERSION_TIMEOUT_MS = 10_000;
const INSTALL_TIMEOUT_MS = 180_000;
const SIGN_IN_PROMPT_TIMEOUT_MS = 25_000;
const SIGN_IN_LIFETIME_MS = 5 * 60_000;
const SIGN_IN_COMPLETE_TIMEOUT_MS = 30_000;

interface ActiveSignIn {
  id: string;
  cliPath: string;
  child: ChildProcess;
  output: string;
  expiry: ReturnType<typeof setTimeout>;
  closed: Promise<number | null>;
}

let activeSignIn: ActiveSignIn | undefined;

async function readColabVersion(cliPath: string): Promise<string | undefined> {
  const run = await runExecutable(
    cliPath,
    ["version"],
    VERSION_TIMEOUT_MS,
  ).catch(() => undefined);
  if (!run || run.timedOut) return undefined;
  return parseColabVersion(run.stdout || run.output);
}

/** First informative line of CLI output for surfacing errors without noise. */
function shortError(output: string, fallback: string): string {
  const lines = output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(
      (line) =>
        line.length > 0 && !/^Traceback \(most recent call last\)/i.test(line),
    );
  const last = lines.at(-1);
  return last ? last.slice(0, 240) : fallback;
}

async function missingCliState(): Promise<ColabSetupState> {
  const installer = await findColabInstaller();
  return {
    status: "missing-cli",
    installer: installer?.name,
    installCommand: installer?.command,
  };
}

/** Checks `colab` installation, OAuth sign-in state, and compute-unit balance. */
export async function colabSetupStatus(): Promise<ColabSetupState> {
  const cliPath = await findColabCli();
  if (!cliPath) return missingCliState();

  const [version, usageRun] = await Promise.all([
    readColabVersion(cliPath),
    runExecutable(cliPath, ["usage"], PROBE_TIMEOUT_MS).catch(() => undefined),
  ]);

  if (!usageRun) {
    return {
      status: "error",
      cliPath,
      version,
      message: "Couldn't run the Colab CLI.",
    };
  }
  if (usageRun.timedOut) {
    return {
      status: "error",
      cliPath,
      version,
      message: "Timed out checking Google Colab usage.",
    };
  }

  const combined = `${usageRun.stdout}\n${usageRun.output}`;
  const usage = parseColabUsage(combined);
  if (usageRun.code === 0 && usage) {
    return { status: "ready", cliPath, version, usage };
  }
  if (outputLooksSignedOut(combined)) {
    return { status: "signed-out", cliPath, version };
  }
  return {
    status: "error",
    cliPath,
    version,
    message: shortError(
      usageRun.output || usageRun.stdout,
      "Couldn't read Google Colab usage.",
    ),
  };
}

/** Installs `google-colab-cli` using the best available local package tool. */
export async function colabInstallCli(): Promise<ColabSetupState> {
  const existing = await findColabCli();
  if (existing) return colabSetupStatus();

  const installer = await findColabInstaller();
  if (!installer) {
    throw new Error(
      "No uv, pipx, or pip installer was found on this computer. Install uv or Python first, then try again.",
    );
  }

  const run = await runExecutable(
    installer.path,
    installer.args,
    INSTALL_TIMEOUT_MS,
  );
  if (run.timedOut) {
    throw new Error(`Timed out running \`${installer.command}\`.`);
  }
  if (run.code !== 0) {
    throw new Error(
      shortError(run.output, `\`${installer.command}\` failed.`),
    );
  }

  return colabSetupStatus();
}

async function cancelActiveSignIn(): Promise<void> {
  const current = activeSignIn;
  if (!current) return;
  activeSignIn = undefined;
  clearTimeout(current.expiry);
  await stopProcessTree(current.child).catch(() => {});
}

function spawnSignInAttempt(cliPath: string): ActiveSignIn {
  const child = spawnExecutable(cliPath, ["usage"], {
    env: { ...process.env, PYTHONUNBUFFERED: "1" },
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
    detached: process.platform !== "win32",
  });

  const attempt: ActiveSignIn = {
    id: randomUUID(),
    cliPath,
    child,
    output: "",
    expiry: setTimeout(() => {
      if (activeSignIn?.id === attempt.id) void cancelActiveSignIn();
    }, SIGN_IN_LIFETIME_MS),
    closed: new Promise((resolve) => {
      child.once("error", () => resolve(null));
      child.once("close", (code) => resolve(code));
    }),
  };

  const append = (chunk: Buffer) => {
    attempt.output = (attempt.output + chunk.toString()).slice(-20_000);
  };
  child.stdout?.on("data", append);
  child.stderr?.on("data", append);
  return attempt;
}

async function startSignIn(): Promise<ColabSignInResult> {
  await cancelActiveSignIn();
  const cliPath = await findColabCli();
  if (!cliPath) {
    return { kind: "done", setup: await missingCliState() };
  }

  const attempt = spawnSignInAttempt(cliPath);
  activeSignIn = attempt;

  return new Promise<ColabSignInResult>((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      attempt.child.stdout?.off("data", check);
      attempt.child.stderr?.off("data", check);
      fn();
    };

    const check = () => {
      const url = extractColabAuthUrl(attempt.output);
      if (url) {
        finish(() => resolve({ kind: "prompt", attempt: { attemptId: attempt.id, url } }));
      }
    };

    const timer = setTimeout(() => {
      finish(() => {
        void cancelActiveSignIn();
        reject(new Error("Timed out waiting for Google Colab's sign-in link."));
      });
    }, SIGN_IN_PROMPT_TIMEOUT_MS);

    attempt.child.stdout?.on("data", check);
    attempt.child.stderr?.on("data", check);

    void attempt.closed.then(async (code) => {
      if (settled) return;
      if (activeSignIn?.id === attempt.id) {
        activeSignIn = undefined;
        clearTimeout(attempt.expiry);
      }
      const usage = parseColabUsage(attempt.output);
      if (code === 0 && usage) {
        const version = await readColabVersion(cliPath);
        finish(() =>
          resolve({
            kind: "done",
            setup: { status: "ready", cliPath, version, usage },
          }),
        );
        return;
      }
      finish(() =>
        reject(
          new Error(
            shortError(attempt.output, "Couldn't start Google Colab sign-in."),
          ),
        ),
      );
    });
  });
}

async function completeSignIn(
  attemptId: string,
  code: string,
): Promise<ColabSignInResult> {
  const attempt = activeSignIn;
  if (!attempt || attempt.id !== attemptId) {
    throw new Error("This sign-in expired. Start sign-in again.");
  }

  activeSignIn = undefined;
  clearTimeout(attempt.expiry);

  const exitCode = await new Promise<number | null>((resolve, reject) => {
    const timer = setTimeout(() => {
      void stopProcessTree(attempt.child).catch(() => {});
      reject(new Error("Timed out finishing Google Colab sign-in."));
    }, SIGN_IN_COMPLETE_TIMEOUT_MS);

    void attempt.closed.then((exit) => {
      clearTimeout(timer);
      resolve(exit);
    });

    if (!attempt.child.stdin || attempt.child.stdin.destroyed) {
      clearTimeout(timer);
      reject(new Error("This sign-in closed before the code was entered."));
      return;
    }
    attempt.child.stdin.end(`${code.trim()}\n`);
  });

  if (exitCode !== 0) {
    // Never include the user's submitted authorization code in error output.
    throw new Error(
      "Google Colab rejected that authorization code. Try signing in again.",
    );
  }

  const usage = parseColabUsage(attempt.output);
  if (usage) {
    const version = await readColabVersion(attempt.cliPath);
    return {
      kind: "done",
      setup: { status: "ready", cliPath: attempt.cliPath, version, usage },
    };
  }
  return { kind: "done", setup: await colabSetupStatus() };
}

/** Drives `colab`'s copy-paste OAuth flow (`start`, `complete`, or `cancel`). */
export async function colabSignIn(
  input: ColabSignInRequest,
): Promise<ColabSignInResult> {
  if (input.kind === "start") return startSignIn();
  if (input.kind === "cancel") {
    if (activeSignIn?.id === input.attemptId) await cancelActiveSignIn();
    return { kind: "done", setup: await colabSetupStatus() };
  }
  return completeSignIn(input.attemptId, input.code);
}

/** Clears cached Colab OAuth credentials via `colab logout` and rechecks status. */
export async function colabSignOut(): Promise<ColabSetupState> {
  await cancelActiveSignIn();
  const cliPath = await findColabCli();
  if (!cliPath) return missingCliState();

  const run = await runExecutable(cliPath, ["logout"], PROBE_TIMEOUT_MS);
  if (run.timedOut) {
    throw new Error("Timed out signing out of Google Colab.");
  }
  if (run.code !== 0) {
    throw new Error(
      shortError(run.output, "Couldn't sign out of Google Colab."),
    );
  }
  return colabSetupStatus();
}
