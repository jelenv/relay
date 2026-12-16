import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { Store } from "../app/store";
import { Projects } from "../projects/projects";
import { ProjectChats } from "./index";
import { ThreadWorktrees } from "./worktrees";
import { findExecutable } from "../platform/executables";
import { runningSince } from "../terminal-sessions/claude-open";
import { defaultAISettings } from "../../shared/settings";
import { chatSettled } from "../../shared/chat-activity";
import { fakeCli } from "../../tests/fixtures/fake-cli";
import { writeStoredCodexSession } from "../../tests/fixtures/codex-store";
import {
  claudeTurns,
  writeClaudeSession,
  writeCodexSession,
} from "../../tests/fixtures/terminal-sessions";

vi.mock("../platform/executables");

let root: string, repo: string, store: Store, chats: ProjectChats;
let projectId: string;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "relay-continue-")));
  repo = join(root, "repo");
  await mkdir(repo);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "--quiet");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "T");
  await writeFile(join(repo, "cache.ts"), "guard\n");
  git("add", ".");
  git("commit", "--quiet", "-m", "init");
  const cli = await fakeCli(
    join(root, "agent"),
    await readFile(resolve("tests/fixtures/room-agent.cjs"), "utf8"),
  );
  vi.mocked(findExecutable).mockResolvedValue(cli);
  vi.stubEnv("RELAY_AGENT_CAPTURE", join(root, "capture.jsonl"));
  vi.stubEnv("CLAUDE_CONFIG_DIR", join(root, "claude-home"));
  vi.stubEnv("CODEX_HOME", join(root, "codex-home"));
  store = new Store(join(root, "state"));
  await store.load();
  const projects = new Projects(store);
  projectId = (await projects.add(repo, null)).id;
  chats = new ProjectChats(store, projects, join(root, "chats"), () => {});
});

afterEach(async () => {
  await chats?.dispose();
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true, maxRetries: 20 });
});

const HOUR = 3_600_000;

const turns = [
  { prompt: "TERMINAL first", answer: "First answer" },
  { prompt: "TERMINAL second", answer: "Second answer" },
];

const input = (provider: "claude" | "codex", body: string) => ({
  id: randomUUID(),
  body,
  provider,
  runtimeMode: "approval-required" as const,
  interactionMode: "default" as const,
  choice: { ...defaultAISettings.questions, model: "fixture-model" },
});

const calls = async () =>
  (await readFile(join(root, "capture.jsonl"), "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line))
    .filter((call) => !String(call.cwd).includes("relay-helper-"));
const claudeText = (call: { prompt: string }) =>
  JSON.parse(call.prompt).message.content.find(
    (p: { type: string }) => p.type === "text",
  ).text as string;
async function sendAndSettle(id: string, provider: "claude" | "codex") {
  const before = (await chats.get(id)).messages.length;
  await chats.send(id, input(provider, `@${provider} RELAY next`));
  await vi.waitFor(async () => {
    const { messages } = await chats.get(id);
    expect(messages).toHaveLength(before + 2);
    expect(messages.at(-1)?.status).toBe("complete");
    expect((await chats.status(id))?.status).toBe("done");
  });
}

it("resumes a Claude session no terminal holds, sending only what's new", async () => {
  await writeClaudeSession(
    join(root, "claude-home"),
    repo,
    "claude-idle-1",
    claudeTurns(turns),
    { ago: HOUR },
  );
  const [row] = await chats.terminalSessions(projectId);
  expect(row).toMatchObject({
    provider: "claude",
    id: "claude-idle-1",
    live: false,
    turns: 2,
  });
  expect(row).not.toHaveProperty("path");

  const { chat: summary, created } = await chats.continueTerminalSession(
    projectId,
    {
      provider: "claude",
      session: "claude-idle-1",
    },
  );
  expect(created).toBe(true);
  const chat = await chats.get(summary.id);
  expect(chat.title).toBe("TERMINAL first");
  expect(chat.messages.map((m) => m.body)).toEqual([
    "TERMINAL first",
    "First answer",
    "TERMINAL second",
    "Second answer",
  ]);
  expect(chat.fromTerminal).toEqual({
    provider: "claude",
    session: "claude-idle-1",
    how: "resumed",
    open: false,
    through: chat.messages[3]!.id,
  });
  expect(chat.accounts).toEqual({ claude: "default" });
  // Listed again, it points at its thread; picked again, it opens that thread.
  expect((await chats.terminalSessions(projectId))[0]!.chatId).toBe(summary.id);
  expect(
    await chats.continueTerminalSession(projectId, {
      provider: "claude",
      session: "claude-idle-1",
    }),
  ).toMatchObject({ chat: { id: summary.id }, created: false });

  await sendAndSettle(summary.id, "claude");
  const call = (await calls()).find((c) => c.prompt?.includes("RELAY next"));
  expect(call.args).toContain("--resume=claude-idle-1");
  expect(call.args).not.toContain("--fork-session");
  expect(claudeText(call)).not.toContain("TERMINAL first");
  expect(call.cwd).toBe(repo);
});

it("forks a VS Code Claude session, never resuming it in place", async () => {
  await writeClaudeSession(
    join(root, "claude-home"),
    repo,
    "claude-vscode-1",
    claudeTurns(turns),
    { entrypoint: "claude-vscode", aiTitle: "Cache guard fix", ago: HOUR },
  );
  const [row] = await chats.terminalSessions(projectId);
  expect(row).toMatchObject({
    provider: "claude",
    id: "claude-vscode-1",
    vscode: true,
    live: false,
  });
  const { chat: summary } = await chats.continueTerminalSession(projectId, {
    provider: "claude",
    session: "claude-vscode-1",
  });
  const chat = await chats.get(summary.id);
  expect(chat.fromTerminal).toMatchObject({
    how: "forked",
    vscode: true,
    open: false,
  });
  expect(chat.sessions).toBeUndefined();
  expect(chat.messages.at(-1)?.forkPoint).toEqual({
    thread: "claude-vscode-1",
    at: "assistant-14",
  });

  await sendAndSettle(summary.id, "claude");
  const call = (await calls()).find((c) => c.prompt?.includes("RELAY next"));
  expect(call.args).toEqual(
    expect.arrayContaining([
      "--resume=claude-vscode-1",
      "--fork-session",
      "--resume-session-at=assistant-14",
    ]),
  );
  expect(claudeText(call)).toContain(
    "continues a copy of your session from VS Code",
  );
});

it("forks a Claude session a terminal still writes to, cut after its last finished answer", async () => {
  await writeClaudeSession(
    join(root, "claude-home"),
    repo,
    "claude-live-1",
    // The terminal is mid-turn: a prompt with no answer yet.
    [
      ...claudeTurns(turns),
      ...claudeTurns([{ prompt: "TERMINAL third", answer: "x" }])
        .slice(0, 1)
        .map((e) => ({ ...e, uuid: "u-third", parentUuid: "system-15" })),
    ],
  );
  const { chat: summary } = await chats.continueTerminalSession(projectId, {
    provider: "claude",
    session: "claude-live-1",
  });
  const chat = await chats.get(summary.id);
  // The turn still running in the terminal stays there.
  expect(chat.messages.map((m) => m.body).at(-1)).toBe("Second answer");
  expect(chat.fromTerminal).toMatchObject({ how: "forked", open: true });
  expect(chat.sessions).toBeUndefined();

  await sendAndSettle(summary.id, "claude");
  const call = (await calls()).find((c) => c.prompt?.includes("RELAY next"));
  expect(call.args).toEqual(
    expect.arrayContaining([
      "--resume=claude-live-1",
      "--fork-session",
      "--resume-session-at=assistant-14",
    ]),
  );
  expect(claudeText(call)).toContain(
    "continues a copy of your session from a terminal, where it is still open",
  );
  expect(claudeText(call)).not.toContain("TERMINAL first");
});

it("forks a quiet Claude session a running claude still lists, unless that pid now runs something else", async () => {
  const home = join(root, "claude-home");
  await writeClaudeSession(home, repo, "claude-held-1", claudeTurns(turns), {
    ago: HOUR,
  });
  const started = (await runningSince([process.pid])).get(process.pid);
  expect(started).toBeTruthy();
  const listed = (procStart: string) =>
    writeFile(
      join(home, "sessions", `${process.pid}.json`),
      JSON.stringify({
        pid: process.pid,
        sessionId: "claude-held-1",
        cwd: repo,
        procStart,
      }),
    );
  await mkdir(join(home, "sessions"));
  // The pid was reused: the claude that listed it started at another time.
  await listed("Thu Jan  1 00:00:00 2026");
  expect((await chats.terminalSessions(projectId))[0]).toMatchObject({
    live: false,
  });
  await listed(started!);
  expect((await chats.terminalSessions(projectId))[0]).toMatchObject({
    live: true,
  });

  const { chat: summary } = await chats.continueTerminalSession(projectId, {
    provider: "claude",
    session: "claude-held-1",
  });
  const chat = await chats.get(summary.id);
  expect(chat.fromTerminal).toMatchObject({ how: "forked", open: true });
  expect(chat.sessions).toBeUndefined();
  expect(chat.messages.at(-1)?.forkPoint).toEqual({
    thread: "claude-held-1",
    at: "assistant-14",
  });
});

it("imports a SQLite desktop chat once and continues using a native Codex fork", async () => {
  const id = "desktop-chat-01";
  await writeStoredCodexSession(join(root, "codex-home"), repo, id, turns, {
    name: "Inspect release script",
    ago: 60 * 86_400_000,
  });
  const [row] = await chats.terminalSessions(projectId);
  expect(row).toMatchObject({
    id,
    title: "Inspect release script",
    app: true,
    turns: 2,
  });
  expect(row).not.toHaveProperty("storage");
  expect(row).not.toHaveProperty("path");
  const pick = { provider: "codex" as const, session: id };
  const first = await chats.continueTerminalSession(projectId, pick);
  const second = await chats.continueTerminalSession(projectId, pick);
  expect(first.created).toBe(true);
  expect(second).toMatchObject({ created: false, chat: { id: first.chat.id } });
  const chat = await chats.get(first.chat.id);
  expect(chat.messages.map((m) => m.body)).toEqual(
    turns.flatMap((t) => [t.prompt, t.answer]),
  );
  expect(chat.fromTerminal).toMatchObject({
    how: "forked",
    app: true,
    open: false,
  });
  expect(chat.messages.at(-1)?.forkPoint).toEqual({ thread: id, at: "turn-1" });
  await sendAndSettle(chat.id, "codex");
  const callsMade = await calls();
  expect(
    callsMade.find((c) => c.method === "thread/fork")?.thread,
  ).toMatchObject({ threadId: id, lastTurnId: "turn-1" });
  const prompt = callsMade
    .find((c) => c.turn)
    ?.turn.input.map((i: { text?: string }) => i.text ?? "")
    .join("\n");
  expect(prompt).toContain("RELAY next");
  expect(prompt).not.toContain("TERMINAL first");
});

it("forks Codex sessions at their last finished turn, whether or not one looks open", async () => {
  const home = join(root, "codex-home");
  await writeCodexSession(home, repo, "codex-idle-01", turns, { ago: HOUR });
  await writeCodexSession(home, repo, "codex-live-01", [
    ...turns,
    { prompt: "TERMINAL running", answer: "half", done: false },
  ]);
  const { chat: idle } = await chats.continueTerminalSession(projectId, {
    provider: "codex",
    session: "codex-idle-01",
  });
  expect((await chats.get(idle.id)).fromTerminal).toMatchObject({
    how: "forked",
    open: false,
  });
  await sendAndSettle(idle.id, "codex");
  const { chat: live } = await chats.continueTerminalSession(projectId, {
    provider: "codex",
    session: "codex-live-01",
  });
  expect((await chats.get(live.id)).messages).toHaveLength(4);
  expect((await chats.get(live.id)).fromTerminal).toMatchObject({
    how: "forked",
    open: true,
  });
  await sendAndSettle(live.id, "codex");

  const threads = (await calls()).filter((c) => c.thread);
  expect(threads.map((c) => c.method)).toEqual(["thread/fork", "thread/fork"]);
  expect(threads[0].thread).toMatchObject({
    threadId: "codex-idle-01",
    lastTurnId: "turn-1",
  });
  expect(threads[1].thread).toMatchObject({
    threadId: "codex-live-01",
    lastTurnId: "turn-1",
  });
  const prompts = (await calls())
    .filter((c) => c.turn)
    .map((c) =>
      c.turn.input.map((i: { text?: string }) => i.text ?? "").join("\n"),
    );
  for (const prompt of prompts) expect(prompt).not.toContain("TERMINAL first");
  expect(prompts[0]).toContain(
    "continues a copy of your session from a terminal, cut after",
  );
  expect(prompts[1]).toContain("where it is still open");
});

it("names a thread's copy of a VS Code Codex chat and leaves it out of the list", async () => {
  const home = join(root, "codex-home");
  const vscode = { originator: "codex_vscode", ago: HOUR };
  await writeCodexSession(home, repo, "codex-vscode-01", turns, vscode);
  const { chat: summary } = await chats.continueTerminalSession(projectId, {
    provider: "codex",
    session: "codex-vscode-01",
  });
  await sendAndSettle(summary.id, "codex");
  const copy = (await chats.get(summary.id)).sessions?.codex?.thread;
  expect(copy).toBeTruthy();
  // Codex keeps a fork's origin, so the copy looks like VS Code's own chat.
  await writeCodexSession(home, repo, copy!, turns, vscode);

  const named = (await calls()).filter((c) => c.named);
  expect(named.map((c) => c.named)).toEqual([
    { threadId: copy, name: `${summary.title} (Relay)` },
  ]);

  const rows = await chats.terminalSessions(projectId);
  expect(rows.map((row) => row.id)).toEqual(["codex-vscode-01"]);
  expect(rows[0]).toMatchObject({
    vscode: true,
    chatId: summary.id,
    chatCopies: true,
  });
});

it("lets go of a thread's Codex copy for VS Code and resumes it on the next turn", async () => {
  const home = join(root, "codex-home");
  await writeCodexSession(home, repo, "codex-vscode-02", turns, {
    originator: "codex_vscode",
    ago: HOUR,
  });
  const { chat: summary } = await chats.continueTerminalSession(projectId, {
    provider: "codex",
    session: "codex-vscode-02",
  });
  // Before Codex answers here there is no copy yet: never open the original chat.
  await expect(chats.sessionControls.handOverCodex(summary.id)).rejects.toThrow(
    "This thread has no Codex conversation to open.",
  );
  await sendAndSettle(summary.id, "codex");
  await sendAndSettle(summary.id, "codex");
  const kept = (await calls()).filter((c) => c.thread).length;

  const copy = (await chats.get(summary.id)).sessions?.codex?.thread;
  expect(await chats.sessionControls.handOverCodex(summary.id)).toBe(copy);
  expect((await chats.get(summary.id)).openedInVsCode).toBe(true);
  await sendAndSettle(summary.id, "codex");
  const threads = (await calls()).filter((c) => c.thread);
  expect(threads.slice(kept).map((c) => c.method)).toEqual(["thread/resume"]);
  expect(threads.at(-1).thread.threadId).toBe(copy);
});

it("carries on a VS Code Codex chat itself when asked, and keeps listing it", async () => {
  const home = join(root, "codex-home");
  await writeCodexSession(home, repo, "codex-vscode-03", turns, {
    originator: "codex_vscode",
    ago: HOUR,
  });
  const { chat: summary } = await chats.continueTerminalSession(projectId, {
    provider: "codex",
    session: "codex-vscode-03",
    original: true,
  });
  const chat = await chats.get(summary.id);
  expect(chat.fromTerminal).toMatchObject({ how: "resumed", vscode: true });
  expect(chat.sessions?.codex?.thread).toBe("codex-vscode-03");

  await sendAndSettle(summary.id, "codex");
  await sendAndSettle(summary.id, "codex");
  // Relay lets go of the chat after each turn, so VS Code may write to it:
  // every turn here opens it again.
  const threads = (await calls()).filter((c) => c.thread);
  expect(threads.map((c) => c.method)).toEqual([
    "thread/resume",
    "thread/resume",
  ]);
  expect(threads[0].thread.threadId).toBe("codex-vscode-03");
  // The chat keeps its own name in VS Code.
  expect((await calls()).filter((c) => c.named)).toEqual([]);

  const rows = await chats.terminalSessions(projectId);
  expect(rows).toMatchObject([{ id: "codex-vscode-03", chatId: summary.id }]);
  expect(rows[0]?.chatCopies).toBeUndefined();
});

it("copies a session other than a VS Code Codex chat even when asked for the original", async () => {
  const home = join(root, "codex-home");
  await writeCodexSession(home, repo, "codex-tui-01", turns, { ago: HOUR });
  const pick = {
    provider: "codex" as const,
    session: "codex-tui-01",
    original: true as const,
  };
  const { chat: summary, created } = await chats.continueTerminalSession(
    projectId,
    pick,
  );
  expect(created).toBe(true);
  expect((await chats.get(summary.id)).fromTerminal?.how).toBe("forked");
  // Re-picking the same session reopens that copy instead of duplicating it.
  expect(await chats.continueTerminalSession(projectId, pick)).toMatchObject({
    chat: { id: summary.id },
    created: false,
  });
});

it("brings in the turns written in VS Code on a thread's Codex copy after hand-over, once", async () => {
  const home = join(root, "codex-home");
  const vscode = { originator: "codex_vscode", ago: HOUR };
  await writeCodexSession(home, repo, "codex-vscode-05", turns, vscode);
  const { chat: summary } = await chats.continueTerminalSession(projectId, {
    provider: "codex",
    session: "codex-vscode-05",
  });
  await sendAndSettle(summary.id, "codex");
  const before = await chats.get(summary.id);
  const copy = before.sessions!.codex!.thread!;
  const relayTurn = before.messages.at(-1)!.agentTurn;
  expect(relayTurn).toBeTruthy();
  // Hand over the copy to VS Code, then write a turn there.
  expect(await chats.sessionControls.handOverCodex(summary.id)).toBe(copy);
  await writeCodexSession(
    home,
    repo,
    copy,
    [
      { prompt: "TERMINAL first", answer: "First answer" },
      { prompt: "RELAY next", answer: "Relay's own answer" },
      { prompt: "VS CODE question", answer: "VS CODE answer" },
    ],
    {
      ...vscode,
      startedAt: Date.now() + 1000,
      turnIds: ["turn-0", relayTurn!, "vs-1"],
    },
  );

  expect(await chats.sessionControls.catchUpFromVsCode(summary.id)).toBe(2);
  const after = await chats.get(summary.id);
  const added = after.messages.slice(before.messages.length);
  expect(added.map((m) => [m.role, m.body, m.writtenIn])).toEqual([
    ["user", "VS CODE question", "vscode"],
    ["assistant", "VS CODE answer", "vscode"],
  ]);
  expect(after.vsCodeHeld).toBe(true);
  // Codex wrote them, so it isn't sent them again.
  expect(after.sessions?.codex?.through).toBe(added.at(-1)!.id);
  expect(await chats.sessionControls.catchUpFromVsCode(summary.id)).toBe(0);
});

it("brings in the turns written in VS Code on a Relay-started Codex thread after hand-over and releases the lock after every turn", async () => {
  const home = join(root, "codex-home");
  const summary = await chats.create(projectId, { kind: "project" });
  await sendAndSettle(summary.id, "codex");
  const before = await chats.get(summary.id);
  const codexId = before.sessions!.codex!.thread!;
  const relayTurn = before.messages.at(-1)!.agentTurn!;
  await writeCodexSession(
    home,
    repo,
    codexId,
    [
      { prompt: "RELAY next", answer: "Relay's own answer" },
      { prompt: "VS CODE follow-up", answer: "VS CODE reply" },
    ],
    {
      originator: "relay",
      startedAt: Date.now() + 1000,
      turnIds: [relayTurn, "vs-relay-1"],
    },
  );
  // Before hand-over, Relay doesn't scan for VS Code turns on its own thread.
  expect(await chats.sessionControls.catchUpFromVsCode(summary.id)).toBe(0);

  expect(await chats.sessionControls.handOverCodex(summary.id)).toBe(codexId);
  expect((await chats.get(summary.id)).vsCodeHeld).toBe(true);
  expect(await chats.sessionControls.catchUpFromVsCode(summary.id)).toBe(2);
  const after = await chats.get(summary.id);
  expect(
    after.messages
      .slice(before.messages.length)
      .map((m) => [m.role, m.body, m.writtenIn]),
  ).toEqual([
    ["user", "VS CODE follow-up", "vscode"],
    ["assistant", "VS CODE reply", "vscode"],
  ]);
  expect(await chats.sessionControls.catchUpFromVsCode(summary.id)).toBe(0);

  // Every Relay turn after hand-over lets go of Codex again so VS Code stays unlocked.
  const beforeTurns = (await calls()).filter((c) => c.thread).length;
  await sendAndSettle(summary.id, "codex");
  expect((await chats.get(summary.id)).vsCodeHeld).toBeUndefined();
  await sendAndSettle(summary.id, "codex");
  const resumed = (await calls()).filter((c) => c.thread).slice(beforeTurns);
  expect(resumed.map((c) => c.method)).toEqual([
    "thread/resume",
    "thread/resume",
  ]);
});

it("imports VS Code turns even when a Relay turn ran ahead, and skips pre-upgrade Relay turns", async () => {
  const home = join(root, "codex-home");
  const summary = await chats.create(projectId, { kind: "project" });
  await sendAndSettle(summary.id, "codex");
  // Simulate a pre-upgrade thread whose earlier Relay answer lacked agentTurn.
  const storage = (
    chats as unknown as {
      storage: {
        load(id: string): Promise<import("../../shared/projects").ProjectChat>;
        save(chat: import("../../shared/projects").ProjectChat): Promise<void>;
      };
    }
  ).storage;
  const saved = await storage.load(summary.id);
  const codexId = saved.sessions!.codex!.thread!;
  delete saved.messages.at(-1)!.agentTurn;
  await storage.save(saved);

  await chats.sessionControls.handOverCodex(summary.id);
  await sendAndSettle(summary.id, "codex");
  const afterSecond = await chats.get(summary.id);
  const secondRelayTurn = afterSecond.messages.at(-1)!.agentTurn!;
  // Rollout holds: pre-upgrade Relay turn (started before hand-over), an unseen
  // VS Code turn that landed BEFORE the second Relay turn, and the second Relay turn.
  await writeCodexSession(
    home,
    repo,
    codexId,
    [
      { prompt: "OLD pre-upgrade", answer: "Old answer" },
      { prompt: "VS CODE missed", answer: "VS CODE reply" },
      { prompt: "RELAY next", answer: "Relay's own answer" },
    ],
    {
      originator: "relay",
      startedAt: Date.now() - 10_000,
      turnIds: ["pre-upgrade-0", "vs-between-1", secondRelayTurn],
    },
  );
  // Adjust the VS Code turn's timestamp to be after hand-over while pre-upgrade stays before.
  const file = await (
    chats as unknown as {
      terminal: {
        sessions: { codexThreadFile(id: string): Promise<string | undefined> };
      };
    }
  ).terminal.sessions.codexThreadFile(codexId);
  const raw = await readFile(file!, "utf8");
  const future = new Date(Date.now() + 2000).toISOString();
  const patched = raw
    .split("\n")
    .map((line) => {
      if (!line.includes("vs-between-1")) return line;
      const entry = JSON.parse(line);
      entry.timestamp = future;
      return JSON.stringify(entry);
    })
    .join("\n");
  await writeFile(file!, patched);

  expect(await chats.sessionControls.catchUpFromVsCode(summary.id)).toBe(2);
  const added = (await chats.get(summary.id)).messages.slice(
    afterSecond.messages.length,
  );
  expect(added.map((m) => [m.role, m.body, m.writtenIn])).toEqual([
    ["user", "VS CODE missed", "vscode"],
    ["assistant", "VS CODE reply", "vscode"],
  ]);
});

it("catches up VS Code turns before sending a Relay message so they are not lost", async () => {
  const home = join(root, "codex-home");
  const vscode = { originator: "codex_vscode", ago: HOUR };
  await writeCodexSession(home, repo, "codex-vscode-07", turns, vscode);
  const { chat: summary } = await chats.continueTerminalSession(projectId, {
    provider: "codex",
    session: "codex-vscode-07",
    original: true,
  });
  expect((await chats.get(summary.id)).vsCodeHeld).toBe(true);
  await sendAndSettle(summary.id, "codex");
  const before = await chats.get(summary.id);
  expect(before.vsCodeHeld).toBeUndefined();
  const codexId = before.sessions!.codex!.thread!;
  const relayTurn = before.messages.at(-1)!.agentTurn!;
  await writeCodexSession(
    home,
    repo,
    codexId,
    [
      { prompt: "RELAY next", answer: "Relay's own answer" },
      { prompt: "VS CODE before send", answer: "VS CODE reply before send" },
    ],
    {
      ...vscode,
      startedAt: Date.now() + 1000,
      turnIds: [relayTurn, "vs-before-send"],
    },
  );
  // Send directly without calling catchUpFromVsCode first (e.g. from phone or queue).
  await chats.send(summary.id, input("codex", "@codex RELAY after vscode"));
  await vi.waitFor(async () => {
    const { messages } = await chats.get(summary.id);
    expect(messages).toHaveLength(before.messages.length + 4);
    expect(messages.at(-1)?.status).toBe("complete");
    expect((await chats.status(summary.id))?.status).toBe("done");
  });
  const added = (await chats.get(summary.id)).messages.slice(
    before.messages.length,
  );
  expect(added.slice(0, 2).map((m) => [m.role, m.body, m.writtenIn])).toEqual([
    ["user", "VS CODE before send", "vscode"],
    ["assistant", "VS CODE reply before send", "vscode"],
  ]);
  expect(added[2]?.body).toBe("@codex RELAY after vscode");
});

it("catches up VS Code turns before resuming a stopped thread", async () => {
  const home = join(root, "codex-home");
  const vscode = { originator: "codex_vscode", ago: HOUR };
  await writeCodexSession(home, repo, "codex-vscode-09", turns, vscode);
  const { chat: summary } = await chats.continueTerminalSession(projectId, {
    provider: "codex",
    session: "codex-vscode-09",
    original: true,
  });
  await sendAndSettle(summary.id, "codex");
  const before = await chats.get(summary.id);
  const codexId = before.sessions!.codex!.thread!;
  const relayTurn = before.messages.at(-1)!.agentTurn!;
  await writeCodexSession(
    home,
    repo,
    codexId,
    [
      { prompt: "RELAY next", answer: "Relay's own answer" },
      {
        prompt: "VS CODE before resume",
        answer: "VS CODE reply before resume",
      },
    ],
    {
      ...vscode,
      startedAt: Date.now() + 1000,
      turnIds: [relayTurn, "vs-before-resume"],
    },
  );
  await chats.resume(summary.id);
  await vi.waitFor(async () => {
    const { messages } = await chats.get(summary.id);
    expect(messages).toHaveLength(before.messages.length + 4);
    expect(messages.at(-1)?.status).toBe("complete");
    expect((await chats.status(summary.id))?.status).toBe("done");
  });
  const added = (await chats.get(summary.id)).messages.slice(
    before.messages.length,
  );
  expect(added.slice(0, 2).map((m) => [m.role, m.body, m.writtenIn])).toEqual([
    ["user", "VS CODE before resume", "vscode"],
    ["assistant", "VS CODE reply before resume", "vscode"],
  ]);
});

it("refuses to continue an original VS Code Codex chat in a new worktree", async () => {
  const home = join(root, "codex-home");
  await writeCodexSession(home, repo, "codex-vscode-wt", turns, {
    originator: "codex_vscode",
    ago: HOUR,
  });
  await expect(
    chats.continueTerminalSession(
      projectId,
      { provider: "codex", session: "codex-vscode-wt", original: true },
      "worktree",
    ),
  ).rejects.toThrow("Current checkout");
});

it("skips catch-up on a copy until it is handed over to VS Code", async () => {
  const home = join(root, "codex-home");
  const vscode = { originator: "codex_vscode", ago: HOUR };
  await writeCodexSession(home, repo, "codex-vscode-08", turns, vscode);
  const { chat: summary } = await chats.continueTerminalSession(projectId, {
    provider: "codex",
    session: "codex-vscode-08",
  });
  // Simulate a fork created before any hand-over to VS Code.
  const chat = await chats.get(summary.id);
  chat.sessions = { codex: { thread: "copy-no-turn-01" } };
  await writeCodexSession(home, repo, "copy-no-turn-01", turns, {
    ...vscode,
    startedAt: Date.now() + 1000,
    turnIds: ["copied-0", "copied-1"],
  });
  expect(await chats.sessionControls.catchUpFromVsCode(summary.id)).toBe(0);
});

it("carries on a VS Code Codex chat itself beside a thread that copied it", async () => {
  const home = join(root, "codex-home");
  await writeCodexSession(home, repo, "codex-vscode-06", turns, {
    originator: "codex_vscode",
    ago: HOUR,
  });
  const pick = { provider: "codex" as const, session: "codex-vscode-06" };
  const { chat: copy } = await chats.continueTerminalSession(projectId, pick);
  const { chat: itself, created } = await chats.continueTerminalSession(
    projectId,
    { ...pick, original: true },
  );
  expect(created).toBe(true);
  expect(itself.id).not.toBe(copy.id);
  expect((await chats.get(itself.id)).fromTerminal?.how).toBe("resumed");
  // From now on the session opens the thread carrying it on itself.
  const [row] = await chats.terminalSessions(projectId);
  expect(row).toMatchObject({ id: "codex-vscode-06", chatId: itself.id });
  expect(row?.chatCopies).toBeUndefined();
  expect((await chats.continueTerminalSession(projectId, pick)).chat.id).toBe(
    itself.id,
  );
});

it("names a Codex thread started in Relay after its title, renames it, and preserves manual VS Code renames", async () => {
  const chat = await chats.create(projectId, { kind: "project" });
  await chats.rename(chat.id, "Plan the tracks");
  await sendAndSettle(chat.id, "codex");
  await sendAndSettle(chat.id, "codex");
  // Reconnecting after hand-over without renaming in Relay keeps any name set in VS Code.
  await chats.sessionControls.handOverCodex(chat.id);
  await sendAndSettle(chat.id, "codex");
  await chats.rename(chat.id, "Plan the stations");
  await sendAndSettle(chat.id, "codex");
  // If the user renamed the conversation in VS Code, renaming in Relay leaves that VS Code name alone.
  vi.stubEnv("RELAY_FIXTURE_CODEX_THREAD_NAME", "Renamed in VS Code");
  await chats.rename(chat.id, "Plan the depots");
  await sendAndSettle(chat.id, "codex");
  const names = (await calls()).filter((c) => c.named).map((c) => c.named.name);
  expect(names).toEqual([
    "Plan the tracks (Relay)",
    "Plan the stations (Relay)",
  ]);
});

it("refuses to hand a remote thread over to local VS Code", async () => {
  const chat = await chats.create(projectId, { kind: "project" });
  await sendAndSettle(chat.id, "codex");
  const storage = (
    chats as unknown as {
      storage: {
        load(id: string): Promise<import("../../shared/projects").ProjectChat>;
        save(chat: import("../../shared/projects").ProjectChat): Promise<void>;
      };
    }
  ).storage;
  const saved = await storage.load(chat.id);
  saved.sentTo = {
    id: "handoff-1",
    computerId: "home-1",
    computer: "Home desktop",
    at: Date.now(),
    state: "away",
  };
  await storage.save(saved);

  await expect(chats.sessionControls.handOverCodex(chat.id)).rejects.toThrow(
    "This thread is on Home desktop. Bring it back to continue here.",
  );
  expect((await chats.get(chat.id)).openedInVsCode).toBeUndefined();
});

it("continues in a new worktree with a copy of the folder's edits when the toggle is on", async () => {
  await writeFile(join(repo, "cache.ts"), "guard fixed in the terminal\n");
  await writeClaudeSession(
    join(root, "claude-home"),
    repo,
    "claude-idle-1",
    claudeTurns(turns),
    { ago: HOUR },
  );
  await writeCodexSession(
    join(root, "codex-home"),
    repo,
    "codex-live-01",
    turns,
  );
  const resumed = await chats.continueTerminalSession(
    projectId,
    { provider: "claude", session: "claude-idle-1" },
    "worktree",
    "relay/from-terminal",
  );
  const forked = await chats.continueTerminalSession(
    projectId,
    { provider: "codex", session: "codex-live-01" },
    "worktree",
  );
  const chat = await chats.get(resumed.chat.id);
  const path = chat.worktree!.path!;
  expect(chat.worktree?.branch).toBe("relay/from-terminal");
  expect(await readFile(join(path, "cache.ts"), "utf8")).toBe(
    "guard fixed in the terminal\n",
  );
  // The project folder keeps its own copy.
  expect(await readFile(join(repo, "cache.ts"), "utf8")).toBe(
    "guard fixed in the terminal\n",
  );
  expect(chat.movedIn).toMatchObject({ from: repo, to: path, copied: true });

  await sendAndSettle(resumed.chat.id, "claude");
  await sendAndSettle(forked.chat.id, "codex");
  const all = await calls();
  const claude = all.find((c) => c.prompt?.includes("RELAY next"));
  expect(claude.cwd).toBe(await realpath(path));
  expect(claude.args).toContain("--resume=claude-idle-1");
  expect(claudeText(claude)).toContain("now continues in its own Git worktree");
  const fork = all.find((c) => c.method === "thread/fork");
  const forkPath = (await chats.get(forked.chat.id)).worktree!.path!;
  expect(fork.thread).toMatchObject({
    threadId: "codex-live-01",
    lastTurnId: "turn-1",
    cwd: forkPath,
  });
  const codexInput = all
    .find((c) => c.turn)
    .turn.input.map((i: { text?: string }) => i.text ?? "")
    .join("\n");
  expect(codexInput).toContain("now continues in its own Git worktree");
  expect(codexInput).toContain(
    "continues a copy of your session from a terminal",
  );
  // Said once.
  expect((await chats.get(resumed.chat.id)).movedIn).toBeUndefined();
});

it("makes one thread for a session picked twice at once, none when its worktree fails, and keeps to an archived one", async () => {
  await writeClaudeSession(
    join(root, "claude-home"),
    repo,
    "claude-idle-1",
    claudeTurns(turns),
    { ago: HOUR },
  );
  await writeCodexSession(
    join(root, "codex-home"),
    repo,
    "codex-idle-01",
    turns,
    { ago: HOUR },
  );
  const pick = { provider: "claude", session: "claude-idle-1" } as const;
  const [first, second] = await Promise.all([
    chats.continueTerminalSession(projectId, pick, "worktree"),
    chats.continueTerminalSession(projectId, pick, "worktree"),
  ]);
  expect([first.created, second.created]).toEqual([true, false]);
  expect(second.chat.id).toBe(first.chat.id);
  expect(second.chat.worktree?.path).toBeTruthy();
  expect(chats.list(projectId)).toHaveLength(1);

  vi.spyOn(ThreadWorktrees.prototype, "copyFor").mockRejectedValueOnce(
    new Error("Disk full"),
  );
  await expect(
    chats.continueTerminalSession(
      projectId,
      { provider: "codex", session: "codex-idle-01" },
      "worktree",
    ),
  ).rejects.toThrow("Disk full");
  expect(chats.list(projectId)).toHaveLength(1);
  expect(
    (await chats.terminalSessions(projectId)).find(
      (r) => r.provider === "codex",
    )?.chatId,
  ).toBeUndefined();

  await chats.triage(first.chat.id, { kind: "archive" });
  expect(
    (await chats.terminalSessions(projectId)).find(
      (r) => r.provider === "claude",
    )?.chatId,
  ).toBe(first.chat.id);
  expect(await chats.continueTerminalSession(projectId, pick)).toMatchObject({
    chat: { id: first.chat.id },
    created: false,
  });
});

it("refuses a session from another folder or one that isn't there", async () => {
  await writeClaudeSession(
    join(root, "claude-home"),
    join(root, "elsewhere"),
    "claude-other1",
    claudeTurns(turns),
  );
  await expect(
    chats.continueTerminalSession(projectId, {
      provider: "claude",
      session: "claude-other1",
    }),
  ).rejects.toThrow("no longer in this project's folder");
  expect(chats.list(projectId)).toHaveLength(0);
});

it("keeps draft links when creating a continued session without changing an existing continuation", async () => {
  await writeClaudeSession(
    join(root, "claude-home"),
    repo,
    "linked-session",
    claudeTurns(turns),
    { ago: HOUR },
  );
  const links = [{ path: join(root, "backend"), access: "read" as const }];
  const first = await chats.continueTerminalSession(
    projectId,
    { provider: "claude", session: "linked-session" },
    "checkout",
    undefined,
    links,
  );
  expect(first.created).toBe(true);
  expect((await chats.get(first.chat.id)).links).toEqual(links);
  const again = await chats.continueTerminalSession(
    projectId,
    { provider: "claude", session: "linked-session" },
    "checkout",
    undefined,
    [],
  );
  expect(again.created).toBe(false);
  expect(again.chat.links).toEqual(links);
});

for (const provider of ["codex", "claude"] as const) {
  it(`continues a settled bulk ${provider} import without its source and sends all history once`, async () => {
    const history = Array.from({ length: 20 }, (_, i) => ({
      prompt: `Original requirement ${i}${i === 0 ? "x".repeat(13_000) + "EARLIEST_END" : ""}`,
      answer: `Original answer ${i}`,
    }));
    const sourceHome = join(root, `${provider}-home`);
    if (provider === "codex")
      await writeStoredCodexSession(
        sourceHome,
        repo,
        "independent-chat-01",
        history,
        { ago: HOUR },
      );
    else
      await writeClaudeSession(
        sourceHome,
        repo,
        "independent-chat-01",
        claudeTurns(history),
        { ago: HOUR },
      );
    const [source] = await chats.imports.list(provider);
    const result = await chats.imports.run(provider, [
      { key: source!.key, chats: ["independent-chat-01"] },
    ]);
    expect(result.failures).toEqual([]);
    const imported = result.projects[0]!.chats[0]!.chat;
    expect(imported.settledAt).toBe(imported.updated);
    expect(imported.seenAt).toBe(imported.updated);
    expect(imported.fromTerminal?.how).toBe("text");
    // No source files or provider-native session survives the import.
    await rm(sourceHome, { recursive: true });
    await sendAndSettle(imported.id, provider);
    const messages = (await chats.get(imported.id)).messages;
    expect(messages.at(-1)?.status).toBe("complete");
    expect(
      chatSettled(chats.list(projectId).find((c) => c.id === imported.id)!),
    ).toBe(false);
    const firstCalls = await calls();
    const prompt =
      provider === "codex"
        ? firstCalls
            .find((c) => c.turn)
            ?.turn.input.map((i: { text?: string }) => i.text ?? "")
            .join("\n")
        : claudeText(firstCalls.find((c) => c.prompt?.includes("RELAY next")));
    expect(prompt).toContain(history[0]!.prompt);
    expect(prompt).toContain("Original answer 19");
    if (provider === "codex")
      expect(firstCalls.filter((c) => c.thread).map((c) => c.method)).toEqual([
        "thread/start",
      ]);
    await sendAndSettle(imported.id, provider);
    const all = await calls();
    const second =
      provider === "codex"
        ? all
            .filter((c) => c.turn)
            .at(-1)
            .turn.input.map((i: { text?: string }) => i.text ?? "")
            .join("\n")
        : claudeText(
            all.filter((c) => c.prompt?.includes("RELAY next")).at(-1),
          );
    expect(second).not.toContain("Original requirement 0");
  });
}

it.each(["fork", "resume"])(
  "recovers an older imported native %s once before starting its turn",
  async (opening) => {
    const history = Array.from({ length: 20 }, (_, i) => ({
      prompt: `Saved requirement ${i}`,
      answer: `Saved answer ${i}`,
    }));
    await writeStoredCodexSession(
      join(root, "codex-home"),
      repo,
      "missing-rollout-01",
      history,
    );
    const { chat } = await chats.continueTerminalSession(projectId, {
      provider: "codex",
      session: "missing-rollout-01",
    });
    if (opening === "resume") {
      await sendAndSettle(chat.id, "codex");
      await chats.dispose();
      chats = new ProjectChats(
        store,
        new Projects(store),
        join(root, "chats"),
        () => {},
      );
    }
    vi.stubEnv("RELAY_FIXTURE_MISSING_ROLLOUT", "1");
    await sendAndSettle(chat.id, "codex");
    const all = await calls();
    expect(all.filter((c) => c.thread).map((c) => c.method)).toEqual(
      opening === "fork"
        ? ["thread/fork", "thread/start"]
        : ["thread/fork", "thread/resume", "thread/start"],
    );
    expect(all.filter((c) => c.turn)).toHaveLength(opening === "fork" ? 1 : 2);
    const prompt = all
      .filter((c) => c.turn)
      .at(-1)
      .turn.input.map((i: { text?: string }) => i.text ?? "")
      .join("\n");
    expect(prompt).toContain("Saved requirement 0");
    expect(prompt).toContain("Saved answer 19");
    expect((await chats.get(chat.id)).fromTerminal?.how).toBe("text");
  },
);

it("auto-clears vsCodeHeld during catch-up once Codex's writer-lock file disappears", async () => {
  const codexHome = join(root, "codex-home");
  const locks = join(codexHome, "thread-writer-locks");
  const id = "codex-lock-clear-01";
  await mkdir(locks, { recursive: true });
  await writeFile(join(locks, `${id}.lock`), "");
  await writeCodexSession(codexHome, repo, id, turns, {
    originator: "codex_vscode",
  });
  const { chat } = await chats.continueTerminalSession(projectId, {
    provider: "codex",
    session: id,
    original: true,
  });
  expect((await chats.get(chat.id)).vsCodeHeld).toBe(true);

  // While the lock file exists, catch-up keeps vsCodeHeld set.
  await chats.sessionControls.catchUpFromVsCode(chat.id);
  expect((await chats.get(chat.id)).vsCodeHeld).toBe(true);

  // Once VS Code reloads and drops the lock file, catch-up clears vsCodeHeld.
  await rm(join(locks, `${id}.lock`));
  await chats.sessionControls.catchUpFromVsCode(chat.id);
  expect((await chats.get(chat.id)).vsCodeHeld).toBeUndefined();
});

it("continues a VS Code Claude chat in place, catches up VS Code turns, and tracks live tab state", async () => {
  const claudeHome = join(root, "claude-home");
  const sessionsDir = join(claudeHome, "sessions");
  // Match the fixture CLI's reported session_id so resumed turns keep the same id.
  const id = "fixture-claude";
  await mkdir(sessionsDir, { recursive: true });
  // Use our own live PID so `claudeVsCodeOpen` treats the VS Code tab as open.
  const openFile = join(sessionsDir, `${process.pid}.json`);
  await writeFile(
    openFile,
    JSON.stringify({
      pid: process.pid,
      sessionId: id,
      entrypoint: "claude-vscode",
    }),
  );
  await writeClaudeSession(
    claudeHome,
    repo,
    id,
    claudeTurns([{ prompt: "First from VS Code", answer: "First answer" }]),
    { entrypoint: "claude-vscode" },
  );

  // Original VS Code Claude chat cannot be continued in a worktree.
  await expect(
    chats.continueTerminalSession(
      projectId,
      { provider: "claude", session: id, original: true },
      "worktree",
    ),
  ).rejects.toThrow("Current checkout");

  const { chat: created } = await chats.continueTerminalSession(projectId, {
    provider: "claude",
    session: id,
    original: true,
  });
  const initial = await chats.get(created.id);
  expect(initial.fromTerminal).toMatchObject({
    provider: "claude",
    session: id,
    how: "resumed",
    vscode: true,
  });
  expect(initial.vsCodeHeld).toBe(true);

  // Closing the VS Code tab drops its session file; catch-up clears vsCodeHeld.
  await rm(openFile);
  await chats.sessionControls.catchUpFromVsCode(created.id);
  expect((await chats.get(created.id)).vsCodeHeld).toBeUndefined();

  // Relay writes a turn; handing over while VS Code tab is closed needs no reload first.
  await sendAndSettle(created.id, "claude");
  const cleanHandover = await chats.sessionControls.handOverToVsCode(
    created.id,
  );
  expect(cleanHandover).toMatchObject({
    provider: "claude",
    sessionId: id,
    needsReloadFirst: false,
  });

  // If VS Code still has the tab open after Relay wrote the latest turn, reload first.
  await writeFile(
    openFile,
    JSON.stringify({
      pid: process.pid,
      sessionId: id,
      entrypoint: "claude-vscode",
    }),
  );
  const staleHandover = await chats.sessionControls.handOverToVsCode(
    created.id,
  );
  expect(staleHandover).toMatchObject({
    provider: "claude",
    sessionId: id,
    needsReloadFirst: true,
  });

  // Append a Relay sdk-ts turn (skipped) and a new VS Code turn (imported) on disk.
  const grown = claudeTurns([
    { prompt: "First from VS Code", answer: "First answer" },
    { prompt: "Relay turn", answer: "Relay reply" },
    { prompt: "Follow-up in VS Code", answer: "VS Code reply" },
  ]);
  const later = Date.now() + 1000;
  for (let i = 8; i < grown.length; i++)
    grown[i] = {
      ...grown[i],
      timestamp: new Date(later + i * 1000).toISOString(),
      ...(i < 16 ? { entrypoint: "sdk-ts" } : {}),
    };
  await writeClaudeSession(claudeHome, repo, id, grown, {
    entrypoint: "claude-vscode",
  });
  const added = await chats.sessionControls.catchUpFromVsCode(created.id);
  expect(added).toBe(2);
  const after = await chats.get(created.id);
  expect(after.vsCodeHeld).toBe(true);
  expect(
    after.messages.slice(-2).map((m) => [m.role, m.body, m.writtenIn]),
  ).toEqual([
    ["user", "Follow-up in VS Code", "vscode"],
    ["assistant", "VS Code reply", "vscode"],
  ]);
});

it("hands a Relay-started Claude thread over to VS Code, patches its JSONL, and catches up VS Code replies", async () => {
  const claudeHome = join(root, "claude-home");
  const id = "fixture-claude";
  const chat = await chats.create(projectId, { kind: "project" });
  await chats.rename(chat.id, "Investigate cache");
  await sendAndSettle(chat.id, "claude");
  const summary = chats.list(projectId).find((c) => c.id === chat.id);
  expect(summary?.hasClaudeSession).toBe(true);

  // Write the sdk-ts JSONL that real Claude CLI produces for the Relay turn.
  const jsonlPath = await writeClaudeSession(
    claudeHome,
    repo,
    id,
    claudeTurns([{ prompt: "RELAY next", answer: "Relay initial answer" }]),
    { entrypoint: "sdk-ts" },
  );

  const handover = await chats.sessionControls.handOverToVsCode(chat.id);
  expect(handover).toMatchObject({
    provider: "claude",
    sessionId: id,
    needsReloadFirst: false,
  });
  const afterHandover = await chats.get(chat.id);
  expect(afterHandover.openedInVsCode).toBe(true);
  expect(afterHandover.vsCodeHeld).toBe(true);
  expect(afterHandover.vsCodeSince).toBeTypeOf("number");

  // The JSONL head is now exposed to VS Code and titled after the Relay thread.
  const patched = await readFile(jsonlPath, "utf8");
  expect(patched).toContain('"entrypoint":"relay"');
  expect(patched).toContain('"customTitle":"Investigate cache (Relay)"');

  // VS Code appends a follow-up turn; catch-up brings only the VS Code turn into Relay.
  const grown = claudeTurns([
    { prompt: "RELAY next", answer: "Relay initial answer" },
    { prompt: "Follow-up from VS Code", answer: "Answer from VS Code" },
  ]);
  const later = Date.now() + 1000;
  for (let i = 8; i < grown.length; i++)
    grown[i] = {
      ...grown[i],
      entrypoint: "claude-vscode",
      timestamp: new Date(later + i * 1000).toISOString(),
    };
  await writeClaudeSession(claudeHome, repo, id, grown, {
    entrypoint: "relay",
  });
  const added = await chats.sessionControls.catchUpFromVsCode(chat.id);
  expect(added).toBe(2);
  const synced = await chats.get(chat.id);
  expect(
    synced.messages.slice(-2).map((m) => [m.role, m.body, m.writtenIn]),
  ).toEqual([
    ["user", "Follow-up from VS Code", "vscode"],
    ["assistant", "Answer from VS Code", "vscode"],
  ]);
});
