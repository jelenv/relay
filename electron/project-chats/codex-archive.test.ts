import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { triageState } from "../../shared/chat-activity";
import type { ProjectChat } from "../../shared/projects";
import { defaultAISettings } from "../../shared/settings";
import { fakeCli } from "../../tests/fixtures/fake-cli";
import { findExecutable } from "../platform/executables";
import { Projects } from "../projects/projects";
import { Store } from "../app/store";
import { relaysCodexThread } from "./codex-archive";
import { ProjectChats } from "./index";

vi.mock("../platform/executables");

let root: string, store: Store, chats: ProjectChats;
let projectId: string;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "relay-codex-archive-")));
  const repo = join(root, "repo");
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

const calls = async () =>
  (await readFile(join(root, "capture.jsonl"), "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));

async function sendAndSettle(id: string) {
  const before = await chats.get(id);
  await chats.send(id, {
    id: randomUUID(),
    body: "@codex RELAY next",
    provider: "codex",
    runtimeMode: "approval-required",
    interactionMode: "default",
    choice: { ...defaultAISettings.questions, model: "fixture-model" },
  });
  await vi.waitFor(async () => {
    const { messages } = await chats.get(id);
    expect(messages).toHaveLength(before.messages.length + 2);
    expect(messages.at(-1)?.status).toBe("complete");
    if (!before.archivedAt)
      expect((await chats.status(id))?.status).toBe("done");
  });
}

it("archives the Codex thread Relay started along with its thread, and brings it back", async () => {
  const chat = await chats.create(projectId, { kind: "project" });
  await sendAndSettle(chat.id);
  const open = triageState(await chats.get(chat.id));
  await chats.triage(chat.id, { kind: "archive" });
  await vi.waitFor(async () =>
    expect((await calls()).map((c) => c.archived).filter(Boolean)).toEqual([
      { threadId: "fixture-thread" },
    ]),
  );
  const archived = triageState(await chats.get(chat.id));
  await chats.triage(chat.id, { kind: "restore", from: archived, to: open });
  await vi.waitFor(async () =>
    expect((await calls()).map((c) => c.unarchived).filter(Boolean)).toEqual([
      { threadId: "fixture-thread" },
    ]),
  );
});

it("archives in Relay immediately even when another app holds its Codex conversation", async () => {
  const chat = await chats.create(projectId, { kind: "project" });
  await sendAndSettle(chat.id);
  vi.stubEnv("RELAY_FIXTURE_CODEX_ARCHIVE_BUSY", "1");

  const summary = await chats.triage(chat.id, { kind: "archive" });
  expect(summary.archivedAt).toBeDefined();
  expect((await chats.get(chat.id)).archivedAt).toBeDefined();
});

it("restores an archived thread without waiting behind a slow worktree teardown", async () => {
  const chat = await chats.create(projectId, { kind: "project" });
  const open = triageState(await chats.get(chat.id));
  let releaseTeardown!: () => void;
  const teardown = new Promise<void>((resolve) => {
    releaseTeardown = resolve;
  });
  vi.spyOn(chats.worktrees, "dropLanded").mockImplementation(() => teardown);

  await chats.triage(chat.id, { kind: "archive" });
  const archived = triageState(await chats.get(chat.id));

  // Restore must resolve immediately even while worktree teardown holds core.control(id).
  const restored = await chats.triage(chat.id, {
    kind: "restore",
    from: archived,
    to: open,
  });
  expect(restored.archivedAt).toBeUndefined();
  releaseTeardown();
});

it("brings back an archived Codex thread without adding another Relay suffix", async () => {
  vi.stubEnv("RELAY_FIXTURE_CODEX_NAME_ECHO", "1");
  const chat = await chats.create(projectId, { kind: "project" });
  await sendAndSettle(chat.id);
  await chats.triage(chat.id, { kind: "archive" });
  await vi.waitFor(async () =>
    expect((await calls()).some((c) => c.archived)).toBe(true),
  );
  // Archived in Codex, the thread's next message still goes through.
  vi.stubEnv("RELAY_FIXTURE_ARCHIVED", "1");
  await sendAndSettle(chat.id);
  // Its end puts the conversation back, as the thread is still archived.
  await vi.waitFor(async () =>
    expect(
      (await calls())
        .filter(
          (c) => c.method === "thread/resume" || c.unarchived || c.archived,
        )
        .map((c) => c.method ?? (c.archived ? "archive" : "unarchive")),
    ).toEqual([
      "archive",
      "thread/resume",
      "unarchive",
      "thread/resume",
      "archive",
    ]),
  );
  const names = (await calls()).filter((c) => c.named).map((c) => c.named.name);
  const title = (await chats.get(chat.id)).title;
  expect(title).not.toContain("(Relay)");
  expect(names).toEqual(["RELAY next (Relay)", title + " (Relay)"]);
});

it("archives the Codex thread Relay started when its thread is deleted, keeping it recoverable", async () => {
  const chat = await chats.create(projectId, { kind: "project" });
  await sendAndSettle(chat.id);
  await chats.triaging.delete(chat.id);
  await vi.waitFor(async () =>
    expect((await calls()).map((c) => c.archived).filter(Boolean)).toEqual([
      { threadId: "fixture-thread" },
    ]),
  );
  expect((await calls()).filter((c) => c.deleted)).toEqual([]);
});

it("re-archives the source Codex thread right after forking or replying on an archived thread", async () => {
  const chat = await chats.create(projectId, { kind: "project" });
  await sendAndSettle(chat.id);
  const answer = (await chats.get(chat.id)).messages.at(-1)!;
  await chats.triage(chat.id, { kind: "archive" });
  await vi.waitFor(async () =>
    expect((await calls()).some((c) => c.archived)).toBe(true),
  );
  const beforeFork = (await calls()).length;
  vi.stubEnv("RELAY_FIXTURE_ARCHIVED", "1");

  // Forking an archived thread creates an active thread while keeping the archived source archived.
  const forked = await chats.fork(chat.id);
  await sendAndSettle(forked.id);
  const afterFork = (await calls())
    .slice(beforeFork)
    .filter((c) => c.method === "thread/fork" || c.unarchived || c.archived)
    .map((c) => c.method ?? (c.archived ? "archive" : "unarchive"));
  expect(afterFork).toEqual([
    "thread/fork",
    "unarchive",
    "thread/fork",
    "archive",
  ]);

  // A reply on the archived thread also puts its main Codex conversation back in the archive.
  const beforeReply = (await calls()).length;
  const beforeMessages = (await chats.get(chat.id)).messages.length;
  await chats.send(chat.id, {
    id: randomUUID(),
    body: "@codex RELAY reply",
    parentId: answer.id,
    provider: "codex",
    runtimeMode: "approval-required",
    interactionMode: "default",
    choice: { ...defaultAISettings.questions, model: "fixture-model" },
  });
  await vi.waitFor(async () => {
    const { messages } = await chats.get(chat.id);
    expect(messages).toHaveLength(beforeMessages + 2);
    expect(messages.at(-1)?.status).toBe("complete");
  });
  const afterReply = (await calls())
    .slice(beforeReply)
    .filter((c) => c.method === "thread/fork" || c.unarchived || c.archived)
    .map((c) => c.method ?? (c.archived ? "archive" : "unarchive"));
  expect(afterReply).toEqual([
    "thread/fork",
    "unarchive",
    "thread/fork",
    "archive",
  ]);
});

it("leaves a VS Code chat the thread carries on itself to the user", () => {
  const thread = (session: string) =>
    ({
      sessions: { codex: { thread: "codex-1" } },
      fromTerminal: { provider: "codex", session, how: "resumed" },
    }) as unknown as ProjectChat;
  expect(relaysCodexThread(thread("codex-1"))).toBeUndefined();
  // A copy of it is Relay's own.
  expect(relaysCodexThread(thread("codex-0"))).toBe("codex-1");
});
