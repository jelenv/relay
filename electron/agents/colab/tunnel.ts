import type { ChildProcess } from "node:child_process";
import { access, mkdir } from "node:fs/promises";
import { request } from "node:http";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
  findExecutable,
  runExecutable,
  spawnExecutable,
} from "../../platform/executables";
import { stopProcessTree } from "../../platform/terminate";

const REMOTE_PORT = 8090;
const TUNNEL_READY_TIMEOUT_MS = 60_000;
const PROBE_INTERVAL_MS = 1000;

export function colabSshKeyPath(): string {
  return (
    process.env.COLAB_SSH_KEY?.trim() ||
    join(homedir(), ".ssh", "id_ed25519_colab")
  );
}

/** Finds `ssh` (honoring `COLAB_SSH_BIN` for tests or custom setups). */
export async function findSshBinary(): Promise<string> {
  const override = process.env.COLAB_SSH_BIN?.trim();
  if (override) return override;
  return findExecutable("ssh");
}

/** Ensures an ed25519 SSH key exists for Colab proxy connections. */
export async function ensureColabSshKey(): Promise<string> {
  const keyPath = colabSshKeyPath();
  const exists = await access(keyPath)
    .then(() => true)
    .catch(() => false);
  if (exists) return keyPath;

  await mkdir(dirname(keyPath), { recursive: true, mode: 0o700 });
  const keygen =
    process.env.COLAB_SSH_KEYGEN_BIN?.trim() ||
    (await findExecutable("ssh-keygen"));
  const run = await runExecutable(
    keygen,
    ["-t", "ed25519", "-N", "", "-C", "colab-cli", "-f", keyPath],
    20_000,
  );
  if (run.code !== 0) {
    throw new Error(
      `Couldn't generate SSH key for Google Colab: ${run.output.trim() || "ssh-keygen failed"}`,
    );
  }
  return keyPath;
}

function shellQuote(arg: string): string {
  if (/^[\w@%+=:,./-]+$/.test(arg)) return arg;
  return `"${arg.replace(/(["\\$`])/g, "\\$1")}"`;
}

/** Base SSH arguments that tunnel through `colab ssh --proxy-mode`. */
export function colabSshBaseArgs(
  cliPath: string,
  session: string,
  keyPath: string,
): string[] {
  const proxy = `${shellQuote(cliPath)} ssh --proxy-mode -s ${shellQuote(session)} -i ${shellQuote(keyPath)}`;
  return [
    "-i",
    keyPath,
    "-o",
    `ProxyCommand=${proxy}`,
    "-o",
    "StrictHostKeyChecking=no",
    "-o",
    "UserKnownHostsFile=/dev/null",
    "-o",
    "ServerAliveInterval=20",
    "-o",
    "ServerAliveCountMax=3",
    "-o",
    "ConnectTimeout=25",
  ];
}

/** Probes `http://127.0.0.1:<port>/v1/models` and resolves true on HTTP 200. */
export function probeModelsEndpoint(
  port: number,
  timeoutMs = 2000,
): Promise<boolean> {
  return new Promise((resolve) => {
    const req = request(
      {
        hostname: "127.0.0.1",
        port,
        path: "/v1/models",
        method: "GET",
        timeout: timeoutMs,
      },
      (res) => {
        res.resume();
        resolve((res.statusCode ?? 0) >= 200 && (res.statusCode ?? 0) < 300);
      },
    );
    req.on("timeout", () => {
      req.destroy();
      resolve(false);
    });
    req.on("error", () => resolve(false));
    req.end();
  });
}

export interface TunnelHandle {
  stop(): Promise<void>;
}

/**
 * Opens an SSH local port-forward (`127.0.0.1:<port> -> Colab:8090`), waits
 * until `/v1/models` responds 200 OK, and notifies `onDrop` if SSH exits later.
 */
export async function openColabTunnel({
  cliPath,
  session,
  keyPath,
  port,
  signal,
  onLog,
  onDrop,
}: {
  cliPath: string;
  session: string;
  keyPath: string;
  port: number;
  signal: AbortSignal;
  onLog: (line: string) => void;
  onDrop: (reason: string) => void;
}): Promise<TunnelHandle> {
  const sshBin = await findSshBinary();
  const args = [
    "-N",
    "-L",
    `127.0.0.1:${port}:127.0.0.1:${REMOTE_PORT}`,
    "-o",
    "ExitOnForwardFailure=yes",
    ...colabSshBaseArgs(cliPath, session, keyPath),
    "root@colab",
  ];

  const child: ChildProcess = spawnExecutable(sshBin, args, {
    env: process.env,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
    detached: process.platform !== "win32",
  });

  let intentionalStop = false;
  let ready = false;
  let lastStderr = "";

  const record = (chunk: Buffer) => {
    const text = chunk.toString();
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      lastStderr = trimmed;
      onLog(`[tunnel] ${trimmed}`);
    }
  };
  child.stdout?.on("data", record);
  child.stderr?.on("data", record);

  const exited = new Promise<number | null>((resolve) => {
    child.once("error", (err) => {
      lastStderr = err.message;
      resolve(null);
    });
    child.once("close", (code) => {
      resolve(code);
      if (ready && !intentionalStop) {
        onDrop(
          lastStderr || `SSH tunnel closed (exit ${code ?? "signal"}).`,
        );
      }
    });
  });

  const stop = async () => {
    intentionalStop = true;
    await stopProcessTree(child).catch(() => {});
    await exited;
  };

  await waitForTunnelReady(port, exited, signal, () => lastStderr, stop);
  ready = true;
  return { stop };
}

async function waitForTunnelReady(
  port: number,
  exited: Promise<number | null>,
  signal: AbortSignal,
  lastError: () => string,
  stop: () => Promise<void>,
): Promise<void> {
  const deadline = Date.now() + TUNNEL_READY_TIMEOUT_MS;
  let exitedEarly = false;
  void exited.then(() => {
    exitedEarly = true;
  });

  while (Date.now() < deadline) {
    if (signal.aborted) {
      await stop();
      throw new Error("Cancelled.");
    }
    if (exitedEarly) {
      throw new Error(
        lastError() || "SSH tunnel exited before /v1/models responded.",
      );
    }
    if (await probeModelsEndpoint(port)) return;
    await sleepAbortable(PROBE_INTERVAL_MS, signal).catch(async (err) => {
      await stop();
      throw err;
    });
  }

  await stop();
  throw new Error(
    `SSH tunnel did not reach http://127.0.0.1:${port}/v1/models in time.`,
  );
}

export function sleepAbortable(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Error("Cancelled."));
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("Cancelled."));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
