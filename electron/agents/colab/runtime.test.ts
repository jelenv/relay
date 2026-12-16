import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ColabGpuState } from "../../../shared/colab-gpu";
import { ColabGpuRuntime } from "./runtime";

let root: string;
let savedEnv: Record<string, string | undefined>;
let modelServer: Server | undefined;
let modelPort = 0;

async function startFakeModelServer(): Promise<number> {
  modelServer = createServer((req, res) => {
    if (req.url === "/v1/models") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "glm-5.3-flash-uncensored-2.51bpw" }] }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) =>
    modelServer!.listen(0, "127.0.0.1", () => resolve()),
  );
  return (modelServer.address() as AddressInfo).port;
}

async function writeExec(name: string, body: string): Promise<string> {
  const file = join(root, name);
  await writeFile(file, `#!/usr/bin/env node\n${body}\n`, "utf8");
  await chmod(file, 0o755);
  return file;
}

function waitForStatus(
  runtime: ColabGpuRuntime,
  predicate: (state: ColabGpuState) => boolean,
  timeoutMs = 10_000,
): Promise<ColabGpuState> {
  if (predicate(runtime.state())) return Promise.resolve(runtime.state());
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      off();
      reject(
        new Error(
          `Timed out waiting for runtime state; last was ${runtime.state().status}`,
        ),
      );
    }, timeoutMs);
    const off = runtime.subscribe((state) => {
      if (predicate(state)) {
        clearTimeout(timer);
        off();
        resolve(state);
      }
    });
  });
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "relay-colab-runtime-"));
  savedEnv = {
    COLAB_BIN: process.env.COLAB_BIN,
    COLAB_SSH_BIN: process.env.COLAB_SSH_BIN,
    COLAB_SSH_KEY: process.env.COLAB_SSH_KEY,
    COLAB_RETRY_BASE_MS: process.env.COLAB_RETRY_BASE_MS,
    COLAB_OPENCODE_CONFIG: process.env.COLAB_OPENCODE_CONFIG,
    COLAB_IDLE_MS_PER_MINUTE: process.env.COLAB_IDLE_MS_PER_MINUTE,
  };
  const key = join(root, "id_ed25519_colab");
  await writeFile(key, "fake-key", "utf8");
  process.env.COLAB_SSH_KEY = key;
  process.env.COLAB_RETRY_BASE_MS = "50";
  process.env.COLAB_OPENCODE_CONFIG = join(root, "opencode", "opencode.json");
  modelPort = await startFakeModelServer();
});

afterEach(async () => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  await new Promise<void>((resolve) =>
    modelServer ? modelServer.close(() => resolve()) : resolve(),
  );
  modelServer = undefined;
  await rm(root, { recursive: true, force: true });
});

describe("ColabGpuRuntime", () => {
  it("provisions through phases, opens tunnel, handles drop + reconnect, and stops billing", async () => {
    const logFile = join(root, "colab-calls.log");
    const dropFile = join(root, "drop-once.flag");
    await writeFile(dropFile, "1", "utf8");

    process.env.COLAB_BIN = await writeExec(
      "fake-colab",
      `
      const fs = require("node:fs");
      fs.appendFileSync(${JSON.stringify(logFile)}, process.argv.slice(2).join(" ") + "\\n");
      const cmd = process.argv[2];
      if (cmd === "status") {
        console.error("Session not found");
        process.exit(1);
      }
      if (cmd === "new") {
        console.log("Allocated G4 session");
        process.exit(0);
      }
      if (cmd === "stop") {
        console.log("Stopped session");
        process.exit(0);
      }
      `,
    );

    process.env.COLAB_SSH_BIN = await writeExec(
      "fake-ssh",
      `
      const fs = require("node:fs");
      const args = process.argv.slice(2);
      if (args.includes("-N")) {
        // Tunnel process: stay alive, drop once on first connection after ready probe
        const dropFlag = ${JSON.stringify(dropFile)};
        if (fs.existsSync(dropFlag)) {
          fs.rmSync(dropFlag);
          setTimeout(() => {
            console.error("WebSocket closed");
            process.exit(255);
          }, 1500);
        } else {
          setInterval(() => {}, 1000);
        }
      } else {
        // Provisioning script over stdin
        process.stdin.resume();
        process.stdin.on("end", () => {
          console.log("[1/6] Checking tools and Python dependencies");
          console.log("[2/6] Building Project Maya (CUDA sm_120)");
          console.log("[3/6] Downloading DFlash2 drafter");
          console.log("[6/6] Loading GLM-5.3-Flash into VRAM");
          console.log("  OK: Model ready");
          process.exit(0);
        });
      }
      `,
    );

    const runtime = new ColabGpuRuntime();
    let reloadCount = 0;
    runtime.setOpenCodeReload(async () => {
      reloadCount += 1;
      return undefined;
    });
    const phases: string[] = [];
    runtime.subscribe((s) => {
      if (s.status === "starting" && !phases.includes(s.phase)) {
        phases.push(s.phase);
      }
    });

    await runtime.start({ tier: "2.51", context: 131072, port: modelPort });
    const running = await waitForStatus(runtime, (s) => s.status === "running");
    expect(running.status).toBe("running");
    if (running.status === "running") {
      expect(running.endpoint).toBe(`http://127.0.0.1:${modelPort}/v1`);
      expect(running.modelName).toBe("glm-5.3-flash-uncensored-2.51bpw");
      expect(running.openCodeModelId).toBe(
        "colab-g4/glm-5.3-flash-uncensored-2.51bpw",
      );
      expect(running.openCodeSynced).toBe(true);
    }
    const syncedConfig = JSON.parse(
      await readFile(process.env.COLAB_OPENCODE_CONFIG!, "utf8"),
    ) as { provider: Record<string, { options: { baseURL: string } }> };
    expect(syncedConfig.provider["colab-g4"]?.options.baseURL).toBe(
      `http://127.0.0.1:${modelPort}/v1`,
    );
    expect(reloadCount).toBe(1);
    expect(phases).toContain("allocating");
    expect(phases).toContain("building");
    expect(phases).toContain("downloading");
    expect(phases).toContain("loading");
    expect(phases).toContain("tunneling");

    // Tunnel drops automatically on first run -> runtime flags tunnel-dropped
    const dropped = await waitForStatus(
      runtime,
      (s) => s.status === "tunnel-dropped",
    );
    expect(dropped.status).toBe("tunnel-dropped");

    // Reconnect brings it back to running
    const reconnected = await runtime.reconnectTunnel();
    expect(reconnected.status).toBe("running");

    // Stop kills tunnel, calls `colab stop -s glm53`, and removes OpenCode provider entry
    const stopped = await runtime.stop();
    expect(stopped).toEqual({ status: "idle" });

    const cleanedConfig = JSON.parse(
      await readFile(process.env.COLAB_OPENCODE_CONFIG!, "utf8"),
    ) as { provider: Record<string, unknown> };
    expect(cleanedConfig.provider["colab-g4"]).toBeUndefined();
    expect(reloadCount).toBeGreaterThanOrEqual(2);

    const calls = await readFile(logFile, "utf8");
    expect(calls).toContain("new -s glm53 --gpu G4");
    expect(calls).toContain("stop -s glm53");
  });

  it("stops immediately on hard allocation refusals without retrying", async () => {
    let attempts = 0;
    const countFile = join(root, "alloc-count.txt");
    process.env.COLAB_BIN = await writeExec(
      "fake-colab-deny",
      `
      const fs = require("node:fs");
      const cmd = process.argv[2];
      if (cmd === "status") process.exit(1);
      if (cmd === "new") {
        fs.appendFileSync(${JSON.stringify(countFile)}, "1\\n");
        console.error("Allocation refused: TooManyAssignmentsError (HTTP 412)");
        process.exit(1);
      }
      `,
    );

    const runtime = new ColabGpuRuntime();
    await runtime.start({ tier: "3.05", context: 131072, port: modelPort });
    const failed = await waitForStatus(runtime, (s) => s.status === "error");
    expect(failed.status).toBe("error");
    if (failed.status === "error") {
      expect(failed.billingActive).toBe(false);
      expect(failed.message).toMatch(/rejected/i);
    }
    attempts = (await readFile(countFile, "utf8")).trim().split("\n").length;
    expect(attempts).toBe(1);
  });

  it("auto-stops when idle and pauses the idle timer during active Colab turns", async () => {
    const logFile = join(root, "idle-colab.log");
    process.env.COLAB_IDLE_MS_PER_MINUTE = "4"; // 30min -> 120ms for fast testing
    process.env.COLAB_BIN = await writeExec(
      "fake-colab-idle",
      `
      const fs = require("node:fs");
      fs.appendFileSync(${JSON.stringify(logFile)}, process.argv.slice(2).join(" ") + "\\n");
      const cmd = process.argv[2];
      if (cmd === "status") process.exit(1);
      process.exit(0);
      `,
    );
    process.env.COLAB_SSH_BIN = await writeExec(
      "fake-ssh-idle",
      `
      if (process.argv.includes("-N")) {
        setInterval(() => {}, 1000);
      } else {
        process.stdin.resume();
        process.stdin.on("end", () => process.exit(0));
      }
      `,
    );

    const runtime = new ColabGpuRuntime();
    await runtime.start({
      tier: "2.51",
      context: 131072,
      idleStopMinutes: 30,
      port: modelPort,
    });
    await waitForStatus(runtime, (s) => s.status === "running");

    // Hold an active turn past the 120ms idle window: VM must stay running.
    runtime.beginTurn();
    await new Promise((r) => setTimeout(r, 200));
    expect(runtime.state().status).toBe("running");

    // Once the turn finishes, idle auto-stop fires and ends billing.
    runtime.endTurn();
    const stopped = await waitForStatus(runtime, (s) => s.status === "idle");
    expect(stopped).toEqual({ status: "idle" });

    const calls = await readFile(logFile, "utf8");
    expect(calls).toContain("stop -s glm53");
  });
});
