import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import {
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect } from "node:net";
import { AgentHosts, type HostedQuery } from "./client";
import { HostedChild } from "./child";
import type { Asks, Entry } from "./protocol";
import { codexReplay } from "../agents/codex/codex-connection";

// A Claude Code stand-in that asks to run a command before it answers, and
// says what it was told. It logs its pid so the test can see it end.
const cli = `#!${process.execPath}
const { appendFileSync, writeFileSync } = require("node:fs");
appendFileSync(process.env.FAKE_LOG, process.pid + "\\n");
let n = 0;
let pendingSettings;
const emit = (v) => process.stdout.write(JSON.stringify({ uuid: "f" + ++n, session_id: "fake", ...v }) + "\\n");
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  const m = JSON.parse(line);
  if (m.type === "control_request") {
    const answer = () => emit({ type: "control_response", response: { subtype: "success", request_id: m.request_id, response: { asked: m.request.subtype } } });
    if (m.request.subtype === "get_settings" && process.env.FAKE_REQUESTED) {
      pendingSettings = answer;
      writeFileSync(process.env.FAKE_REQUESTED, "received");
      return;
    }
    // Release the old reply only once the next Relay's call is also in flight.
    if (m.request.subtype === "get_context_usage") pendingSettings?.();
    return answer();
  }
  if (m.type === "control_response" && m.response.request_id === "ask-1") {
    const text = "Told: " + m.response.response.behavior;
    emit({ type: "assistant", parent_tool_use_id: null, message: { id: "a", role: "assistant", content: [{ type: "text", text }], usage: {} } });
    return emit({ type: "result", subtype: "success", is_error: false, result: text, duration_ms: 1, duration_api_ms: 1, num_turns: 1, total_cost_usd: 0, usage: {}, modelUsage: {}, permission_denials: [] });
  }
  if (m.type === "user")
    emit({ type: "control_request", request_id: "ask-1", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "ls" }, tool_use_id: "t1" } });
}).on("close", () => process.exit(0));
`;

let root: string, script: string, claude: string, log: string;
const opened: AgentHosts[] = [];

beforeAll(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "relay-agent-host-")));
  script = join(root, "agent-host.mjs");
  await build({
    entryPoints: ["electron/agent-host/host.ts"],
    bundle: true,
    platform: "node",
    format: "esm",
    outfile: script,
    logLevel: "error",
    banner: {
      js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);',
    },
  });
  claude = join(root, "claude");
  await writeFile(claude, cli, { mode: 0o700 });
});

afterEach(async () => {
  for (const hosts of opened.splice(0)) hosts.detach();
  // Each test's hosts end with it.
  const dir = join(root, "hosts");
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    const pid = /^host-(\d+)\.json$/.exec(name)?.[1];
    if (!pid) continue;
    try {
      process.kill(Number(pid), "SIGTERM");
    } catch {}
    await expect.poll(() => alive(Number(pid))).toBe(false);
  }
  await rm(dir, { recursive: true, force: true, maxRetries: 20 });
});

afterAll(() => rm(root, { recursive: true, force: true, maxRetries: 20 }));

const hostsFor = () => {
  const hosts = new AgentHosts(join(root, "hosts"), script);
  opened.push(hosts);
  return hosts;
};

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function open(
  hosts: AgentHosts,
  canUseTool: () => Promise<Asks["canUseTool"]["answer"]>,
  env: Record<string, string> = {},
) {
  log = join(root, `claude-${Date.now()}.log`);
  const query = await hosts.open({
    key: "thread",
    meta: { note: "kept" },
    options: {
      cwd: root,
      pathToClaudeCodeExecutable: claude,
      env: { ...process.env, FAKE_LOG: log, ...env },
    },
    hooks: {},
    handlers: { canUseTool: async () => canUseTool(), hooks: {} },
  });
  query.mark("start");
  query.push({
    type: "user",
    session_id: "",
    parent_tool_use_id: null,
    message: { role: "user", content: "List the files" },
  });
  return query;
}

async function answerOf(query: HostedQuery) {
  for await (const frame of query)
    if (frame.type === "result") return frame.result as string;
}

it("asks again, after a restart, what Claude asked while Relay was away", async () => {
  let asked!: () => void;
  const wasAsked = new Promise<void>((r) => (asked = r));
  const first = hostsFor();
  // Relay goes away with the question unanswered.
  await open(first, () => {
    asked();
    return new Promise(() => {});
  });
  await wasAsked;
  first.detach();

  const [found] = await hostsFor().discover();
  expect(found.info).toMatchObject({ key: "thread", open: true });
  expect(found.info.meta).toEqual({ note: "kept" });
  const query = found.attach({
    canUseTool: async () => ({ behavior: "allow", updatedInput: {} }),
    hooks: {},
  });
  expect(await answerOf(query)).toBe("Told: allow");
});

it("doesn't hand the next Relay the answer to a call the last one made", async () => {
  const first = hostsFor();
  const requested = join(root, "settings-requested");
  const old = await open(first, () => new Promise(() => {}), {
    FAKE_REQUESTED: requested,
  });
  // Call 1 of the old Relay, answered only after it has gone.
  void old.getSettings().catch(() => {});
  await expect
    .poll(() => readFile(requested, "utf8").catch(() => ""))
    .toBe("received");
  first.detach();

  const [found] = await hostsFor().discover();
  const query = found.attach({
    canUseTool: () => new Promise(() => {}),
    hooks: {},
  });
  // Also call 1, of the new one.
  expect(await query.getContextUsage()).toEqual({ asked: "get_context_usage" });
});

it("ends a session Relay closes, and its Claude Code with it", async () => {
  const hosts = hostsFor();
  const query = await open(hosts, async () => ({
    behavior: "allow",
    updatedInput: {},
  }));
  expect(await answerOf(query)).toBe("Told: allow");
  const pid = Number((await readFile(log, "utf8")).trim());
  expect(alive(pid)).toBe(true);
  query.close();
  await expect.poll(() => alive(pid)).toBe(false);
});

it("gives a process back after a restart with what it said meanwhile, and keeps it running", async () => {
  // Echoes each line it's given, and ticks while nobody writes.
  const script = `
    let n = 0;
    setInterval(() => console.log("tick " + ++n), 50);
    require("node:readline").createInterface({ input: process.stdin })
      .on("line", (line) => console.log(line.toUpperCase()));
  `;
  const first = hostsFor();
  const running = await first.openProcess({
    key: "server",
    meta: { provider: "fixture" },
    process: {
      command: process.execPath,
      args: ["-e", script],
      cwd: root,
      env: { ...process.env } as Record<string, string>,
      group: false,
    },
  });
  const heard = new Promise<void>((resolve) =>
    running.read({
      entry: (e) => {
        if (e.kind === "line" && e.text === "HELLO") resolve();
      },
    }),
  );
  running.mark("start", { turn: "thread" });
  running.write("hello");
  await heard;
  first.detach();

  const [found] = await hostsFor().discover();
  expect(found.info).toMatchObject({
    key: "server",
    kind: "process",
    meta: { provider: "fixture" },
  });
  expect(Object.keys(found.info.turns ?? {})).toEqual(["thread"]);
  const back = found.attachProcess();
  const replayed = await new Promise<string[]>((resolve) =>
    back.read({
      replayed: (entries) =>
        resolve(
          entries.flatMap((e) =>
            e.kind === "line" || e.kind === "input"
              ? [`${e.kind}:${e.text}`]
              : [],
          ),
        ),
      entry: () => {},
    }),
  );
  expect(replayed).toEqual(
    expect.arrayContaining(["input:hello", "line:HELLO"]),
  );
  const echoed = new Promise<void>((resolve) =>
    back.read({
      entry: (e) => {
        if (e.kind === "line" && e.text === "AGAIN") resolve();
      },
    }),
  );
  back.write("again");
  await echoed;
});

it("confirms a hosted process tree stopped even when a descendant ignores SIGTERM", async () => {
  const listener = `
    process.on("SIGTERM", () => {});
    const server = require("node:net").createServer();
    server.listen(0, "127.0.0.1", () => console.log(server.address().port));
  `;
  const parent = `
    require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(listener)}], {
      stdio: ["ignore", "inherit", "inherit"]
    });
    setInterval(() => {}, 1000);
  `;
  const running = await hostsFor().openProcess({
    key: "process-tree",
    meta: {},
    process: {
      command: process.execPath,
      args: ["-e", parent],
      cwd: root,
      env: { ...process.env } as Record<string, string>,
      group: true,
    },
  });
  const port = await new Promise<number>((resolve) =>
    running.read({
      entry: (entry) => {
        if (entry.kind === "line") resolve(Number(entry.text));
      },
    }),
  );
  const pid = (await running.pid())!;
  expect(alive(pid)).toBe(true);
  await running.stopTree(8000);
  expect(alive(pid)).toBe(false);
  await expect(
    new Promise((resolve, reject) => {
      const socket = connect(port, "127.0.0.1");
      socket.once("connect", () => {
        socket.destroy();
        reject(new Error("The descendant still accepts connections."));
      });
      socket.once("error", (error) =>
        resolve((error as NodeJS.ErrnoException).code),
      );
    }),
  ).resolves.toBe("ECONNREFUSED");
  running.close();
});

it("starts a new host when the one of its own build was told to drain by another build", async () => {
  const echo = `require("node:readline").createInterface({ input: process.stdin })
    .on("line", (line) => console.log(line.toUpperCase()));`;
  const openEcho = (hosts: AgentHosts) =>
    hosts.openProcess({
      key: "server",
      meta: {},
      process: {
        command: process.execPath,
        args: ["-e", echo],
        cwd: root,
        env: { ...process.env } as Record<string, string>,
        group: false,
      },
    });
  const first = hostsFor();
  // The drained host stays up only while it still has a session.
  await openEcho(first);
  const [drainedPid] = first.pids();
  first.detach();

  const otherBuild = join(root, "agent-host-other.mjs");
  await writeFile(
    otherBuild,
    (await readFile(script, "utf8")) + "\n// other build\n",
  );
  const other = new AgentHosts(join(root, "hosts"), otherBuild);
  opened.push(other);
  await other.discover();
  other.detach();

  // Back on the first build, which trusts a host of its own version.
  const back = hostsFor();
  const running = await openEcho(back);
  const answered = new Promise<string>((resolve) =>
    running.read({
      entry: (e) => {
        if (e.kind === "end") resolve(`ended: ${e.failure}`);
        if (e.kind === "line" && e.text === "HELLO") resolve("echoed");
      },
    }),
  );
  running.write("hello");
  expect(await answered).toBe("echoed");
  expect(back.pids()).not.toEqual([drainedPid]);
});

it("reports a process that died while Relay was away as ended", async () => {
  const first = hostsFor();
  const release = join(root, "exit-process");
  const script = `
    const { existsSync, watch } = require("node:fs");
    watch(${JSON.stringify(root)}, () => {
      if (existsSync(${JSON.stringify(release)})) process.exit(3);
    });
    console.log("hi");
  `;
  const running = await first.openProcess({
    key: "server",
    meta: { provider: "fixture" },
    process: {
      command: process.execPath,
      args: ["-e", script],
      cwd: root,
      env: { ...process.env } as Record<string, string>,
      group: false,
    },
  });
  await new Promise<void>((resolve) => {
    const check = (entry: Entry) => {
      if (entry.kind === "line" && entry.text === "hi") resolve();
    };
    running.read({
      replayed: (entries) => entries.forEach(check),
      entry: check,
    });
  });
  running.mark("start", { turn: "thread" });
  first.detach();
  // Watch the host record the exit, then restart the Relay that adopts it.
  const observer = hostsFor();
  const [observed] = await observer.discover();
  const ended = new Promise<void>((resolve) => {
    const check = (entry: Entry) => {
      if (entry.kind === "end") resolve();
    };
    observed.attachProcess().read({
      replayed: (entries) => entries.forEach(check),
      entry: check,
    });
  });
  await writeFile(release, "");
  await ended;
  observer.detach();

  const [found] = await hostsFor().discover();
  expect(found.info.ended).toBe(true);
  const child = new HostedChild(found.attachProcess());
  const exited = new Promise<number | null>((resolve) =>
    child.on("exit", resolve),
  );
  child.release();
  expect(await exited).toBe(1);
});

it("logs a dev server's error output with its last words, and says its pid", async () => {
  // Exits once told to, with a last line it never ends.
  const script = `
    console.log("listening");
    console.error("deprecated option");
    const lines = require("node:readline").createInterface({ input: process.stdin });
    lines.on("line", () => {
      process.stderr.write("Error: port taken");
      process.exitCode = 3;
      lines.close();
      process.stdin.destroy();
    });
  `;
  const running = await hostsFor().openProcess({
    key: "dev-server",
    meta: { provider: "fixture" },
    process: {
      command: process.execPath,
      args: ["-e", script],
      cwd: root,
      env: { ...process.env } as Record<string, string>,
      group: false,
      logErrors: true,
    },
  });
  const entries: Entry[] = [];
  const ended = new Promise<void>((resolve) =>
    running.read({
      entry: (e) => {
        entries.push(e);
        if (e.kind === "end") resolve();
      },
    }),
  );
  await expect.poll(() => entries.some((e) => e.kind === "line")).toBe(true);
  const pid = await running.pid();
  expect(pid && alive(pid)).toBe(true);
  running.write("stop");
  await ended;
  expect(
    entries.flatMap((e) => (e.kind === "line" ? [e.text] : [])).sort(),
  ).toEqual(["Error: port taken", "deprecated option", "listening"]);
  // Already in the log, so not again in why it ended.
  expect(entries.at(-1)).toMatchObject({
    kind: "end",
    failure: "node exited (3).",
  });
});

it("replays a cut-off Codex turn without the last Relay's replies or answered questions", () => {
  const line = (seq: number, value: unknown) =>
    ({ seq, kind: "line", text: JSON.stringify(value) }) as const;
  const entries = [
    line(0, { method: "turn/started", params: { turn: { id: "old" } } }),
    { seq: 1, kind: "mark", mark: "start", at: 2 } as const,
    line(2, { id: 1, result: { turn: { id: "t" } } }),
    line(3, { method: "turn/started", params: { turn: { id: "t" } } }),
    line(4, { id: 7, method: "item/commandExecution/requestApproval" }),
    {
      seq: 5,
      kind: "input",
      text: JSON.stringify({ id: 7, result: { decision: "accept" } }),
    } as const,
    line(6, { id: 8, method: "item/fileChange/requestApproval" }),
    line(7, { method: "item/agentMessage/delta", params: { delta: "Hi" } }),
    { seq: 8, kind: "line", text: "not json" } as const,
  ];
  expect(codexReplay(entries, 2).map((l) => JSON.parse(l))).toEqual([
    { method: "turn/started", params: { turn: { id: "t" } } },
    { id: 8, method: "item/fileChange/requestApproval" },
    { method: "item/agentMessage/delta", params: { delta: "Hi" } },
  ]);
});
