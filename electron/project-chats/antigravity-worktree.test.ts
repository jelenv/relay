import { execFileSync } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  chats,
  input,
  projectId,
  repo,
  restart,
  root,
  tinyPng,
  useProjectChats,
} from "../../tests/fixtures/project-chats-harness";
import { agentRuntime } from "../agents";
import { serveRelayTools, useRelayMcp, verifyRelayToken } from "../relay-mcp";
import { StartedThreads } from "../started-threads";

const stopTreeControl = vi.hoisted(() => ({ failOnce: false }));

vi.mock("../platform/executables");

vi.mock("../platform/terminate", async (original) => {
  const actual = await original<typeof import("../platform/terminate")>();
  return {
    ...actual,
    stopProcessTree: (...args: Parameters<typeof actual.stopProcessTree>) => {
      if (stopTreeControl.failOnce) {
        stopTreeControl.failOnce = false;
        return Promise.reject(new Error("Process exit was not confirmed"));
      }
      return actual.stopProcessTree(...args);
    },
  };
});

vi.mock("../agents/antigravity/install", async (original) => ({
  ...(await original<object>()),
  ...(await import("../../tests/fixtures/antigravity-stand-in"))
    .antigravityStandIn,
}));

const git = (...args: string[]) =>
  execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });

useProjectChats({
  cli: "acp-agent.cjs",
  prepare: async () => {
    git("branch", "-m", "main");
    await writeFiles(repo, "checkout");
    git("add", ".");
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=t@example.invalid",
      "commit",
      "-qm",
      "Initial",
    );
  },
});

async function writeFiles(folder: string, marker: string) {
  await writeFile(join(folder, "AGENTS.md"), `${marker} instructions`);
  await writeFile(join(folder, "sample.txt"), `${marker} sample`);
}

let closeTools: () => Promise<void>;
let handler: StartedThreads;

beforeEach(async () => {
  const home = join(root, "gemini");
  await mkdir(join(home, "antigravity-acp"), { recursive: true });
  await writeFile(
    join(home, "antigravity-acp", "settings.json"),
    '{"auth":{"type":"fixture"}}',
  );
  vi.stubEnv("GEMINI_HOME", home);
  vi.stubEnv("RELAY_ACP_LOG", join(root, "acp.jsonl"));
  const workspaceSessions = join(root, "acp-sessions");
  await mkdir(workspaceSessions);
  vi.stubEnv(
    "RELAY_ACP_SCENARIO",
    JSON.stringify({
      resume: true,
      image: true,
      workspaceSessions,
      turn: [{ workspace: true }],
      turnByRequest: {
        "simulate a crash": [{ crash: true }],
        "start the worktree move": [
          { moveToWorktree: { branch: "feature" } },
          { write: "old-turn.txt" },
        ],
        "Carry on with what you were doing": [
          { workspace: true, write: "probe.txt" },
        ],
        "inspect after reconnect": [{ workspace: true }],
        "try a second move": [{ moveToWorktree: { branch: "other" } }],
        "try the current branch": [{ moveToWorktree: { branch: "main" } }],
        "try moving when shutdown fails": [
          { moveToWorktree: { branch: "feature" } },
          { write: "old-turn.txt" },
        ],
      },
    }),
  );
  const secret = "a".repeat(64);
  handler = new StartedThreads(chats);
  const serving = serveRelayTools(0, {
    verify: (token) => verifyRelayToken(secret, token),
    call: (...args) => handler.handle(...args),
  });
  await serving.ready;
  closeTools = serving.close;
  const { port } = serving.server.address() as { port: number };
  useRelayMcp({ port, secret });
});

afterEach(async () => {
  stopTreeControl.failOnce = false;
  useRelayMcp(undefined);
  await closeTools?.();
});

function send(
  id: string,
  body: string,
  extra: Partial<Parameters<typeof chats.send>[1]> = {},
) {
  return chats.send(id, {
    ...input(`@antigravity ${body}`),
    provider: "antigravity",
    choice: { model: "", reasoningEffort: "", fast: false },
    ...extra,
  });
}

async function answered(id: string, count: number) {
  await vi.waitFor(
    async () => {
      const chat = await chats.get(id);
      expect(chat.messages).toHaveLength(count);
      expect(chat.messages.at(-1)?.status).not.toBe("streaming");
    },
    { timeout: 20_000, interval: 125 },
  );
  return chats.get(id);
}

function workspace(folder: string, marker: string) {
  return {
    cwd: folder,
    roots: [folder],
    instructions: [`${marker} instructions`],
    sample: `${marker} sample`,
  };
}

async function thread(inWorktree = false) {
  const docs = join(root, "docs");
  await mkdir(docs);
  const links = [{ path: docs, access: "read" as const }];
  const chat = await chats.create(
    projectId,
    { kind: "project" },
    inWorktree ? "worktree" : "checkout",
    { links },
  );
  await chats.rename(chat.id, "Workspace fixture");
  return chat;
}

async function existingWorktree() {
  const folder = join(root, "feature");
  git("worktree", "add", "-qb", "feature", folder);
  await writeFiles(folder, "worktree");
  return folder;
}

async function acpCalls(): Promise<
  {
    method?: string;
    params?: {
      cwd?: string;
      sessionId?: string;
      prompt?: { text?: string; type?: string }[];
    };
  }[]
> {
  return (await readFile(join(root, "acp.jsonl"), "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
}

it("opens a new Antigravity worktree thread with a single workspace", async () => {
  const chat = await thread(true);
  await send(chat.id, "inspect the thread workspace");
  const opened = await answered(chat.id, 2);
  expect(opened.messages[1].status).toBe("complete");
  const folder = opened.worktree!.path!;
  expect(JSON.parse(opened.messages[1].body)).toEqual(
    workspace(folder, "checkout"),
  );
  const calls = await acpCalls();
  expect(calls).toContainEqual(
    expect.objectContaining({
      method: "session/new",
      params: expect.objectContaining({ cwd: folder }),
    }),
  );
});

it("continues an existing Antigravity thread in the worktree without the old checkout", async () => {
  const folder = await existingWorktree();
  const chat = await thread();
  await send(chat.id, "remember the original request");
  const before = await answered(chat.id, 2);
  expect(JSON.parse(before.messages[1].body)).toEqual(
    workspace(repo, "checkout"),
  );
  const original = before.sessions?.antigravity?.thread;
  expect(original).toBeTruthy();

  await send(chat.id, "start the worktree move");
  const moved = await answered(chat.id, 6);
  expect(moved.id).toBe(chat.id);
  expect(moved.worktree?.path).toBe(folder);
  expect(moved.messages.slice(0, 2).map((m) => m.id)).toEqual(
    before.messages.map((m) => m.id),
  );
  expect(moved.messages[4].author).toBe("Relay");
  expect(moved.links).toEqual(chat.links);
  expect(JSON.parse(moved.messages[5].body)).toEqual(
    workspace(folder, "worktree"),
  );
  expect(moved.sessions?.antigravity?.thread).not.toBe(original);
  await expect(readFile(join(folder, "probe.txt"), "utf8")).resolves.toBe(
    "fixture\n",
  );
  await expect(readFile(join(repo, "probe.txt"))).rejects.toMatchObject({
    code: "ENOENT",
  });
  await expect(readFile(join(repo, "old-turn.txt"))).rejects.toMatchObject({
    code: "ENOENT",
  });
  expect(git("status", "--porcelain")).toBe("");

  const replacement = moved.sessions?.antigravity?.thread;
  const continuation = (await acpCalls()).find(
    (call) =>
      call.method === "session/prompt" &&
      call.params?.sessionId === replacement,
  );
  expect(continuation?.params?.prompt?.[0].text).toContain(
    "remember the original request",
  );
  expect(continuation?.params?.prompt?.[0].text).toContain(join(root, "docs"));

  await chats.dispose();
  handler = new StartedThreads(restart());
  await send(chat.id, "inspect after reconnect");
  const reopened = await answered(chat.id, 8);
  expect(reopened.sessions?.antigravity?.thread).toBe(replacement);
  expect(JSON.parse(reopened.messages[7].body)).toEqual(
    workspace(folder, "worktree"),
  );

  await send(chat.id, "try a second move");
  const duplicate = await answered(chat.id, 10);
  expect(duplicate.messages[9].body).toContain(
    "already works in its own worktree",
  );
  expect(duplicate.worktree?.path).toBe(folder);
  expect(duplicate.sessions?.antigravity?.thread).toBe(replacement);
  expect(git("branch", "--list", "other")).toBe("");
});

it("keeps the original session when Git refuses a move", async () => {
  const chat = await thread();
  await send(chat.id, "inspect the original workspace");
  const before = await answered(chat.id, 2);

  await send(chat.id, "try the current branch");
  const rejected = await answered(chat.id, 4);
  expect(rejected.messages[3].body).toContain("project folder's own branch");
  expect(rejected.worktree).toBeUndefined();
  expect(rejected.sessions?.antigravity?.thread).toBe(
    before.sessions?.antigravity?.thread,
  );

  await send(chat.id, "inspect after reconnect");
  expect(JSON.parse((await answered(chat.id, 6)).messages[5].body)).toEqual(
    workspace(repo, "checkout"),
  );
});

it("restarts a reply in the worktree on the same conversation branch", async () => {
  const folder = await existingWorktree();
  const chat = await thread();
  await send(chat.id, "inspect the original workspace");
  const before = await answered(chat.id, 2);
  const parentId = before.messages[1].id;
  await send(chat.id, "start the worktree move", {
    parentId,
    images: [
      {
        name: "fixture.png",
        mimeType: "image/png",
        dataUrl: `data:image/png;base64,${tinyPng}`,
      },
    ],
  });

  const moved = await answered(chat.id, 6);
  expect(
    moved.messages.slice(2).every((message) => message.parentId === parentId),
  ).toBe(true);
  expect(moved.worktree?.path).toBe(folder);
  expect(moved.sessions?.antigravity?.thread).toBeUndefined();
  expect(JSON.parse(moved.messages[5].body)).toEqual(
    workspace(folder, "worktree"),
  );
  const replacement = moved.replySessions?.[parentId]?.antigravity?.thread;
  expect(replacement).toBeTruthy();
  expect(
    (await acpCalls()).find(
      (call) =>
        call.method === "session/prompt" &&
        call.params?.sessionId === replacement,
    )?.params?.prompt,
  ).toEqual(
    expect.arrayContaining([expect.objectContaining({ type: "image" })]),
  );
  expect(git("status", "--porcelain")).toBe("");
});

it("keeps the thread in its checkout when the old process does not confirm exit", async () => {
  const chat = await thread();
  await send(chat.id, "inspect the original workspace");
  const before = await answered(chat.id, 2);
  vi.spyOn(agentRuntime("antigravity"), "closeSession").mockRejectedValueOnce(
    new Error("Process exit was not confirmed"),
  );

  await send(chat.id, "try moving when shutdown fails");
  const rejected = await answered(chat.id, 4);
  expect(rejected.messages[3].status).toBe("cancelled");
  await vi.waitFor(async () => {
    expect((await chats.get(chat.id)).messages[3].trace).toContainEqual(
      expect.objectContaining({
        text: expect.stringContaining("Process exit was not confirmed"),
      }),
    );
  });
  expect(rejected.worktree).toBeUndefined();
  expect(rejected.sessions?.antigravity?.thread).toBe(
    before.sessions?.antigravity?.thread,
  );
  expect(rejected.queue ?? []).toEqual([]);
  await expect(readFile(join(repo, "old-turn.txt"))).rejects.toMatchObject({
    code: "ENOENT",
  });
  expect(git("branch", "--list", "feature")).toBe("");
  expect(git("worktree", "list").trim().split("\n")).toHaveLength(1);
});

it("still lets a user move close an agent whose earlier stop failed", async () => {
  const chat = await thread();
  await send(chat.id, "inspect the original workspace");
  const before = await answered(chat.id, 2);
  const original = before.sessions?.antigravity?.thread;
  const oldPid = Number(original!.split("_")[1]);
  stopTreeControl.failOnce = true;

  await send(chat.id, "try moving when shutdown fails");
  await answered(chat.id, 4);
  await expect(readFile(join(repo, "old-turn.txt"))).rejects.toMatchObject({
    code: "ENOENT",
  });

  await chats.worktrees.move(chat.id);
  await vi.waitFor(() => expect(() => process.kill(oldPid, 0)).toThrow());
  const folder = (await chats.get(chat.id)).worktree!.path!;
  await writeFiles(folder, "worktree");
  await send(chat.id, "inspect after reconnect");
  const moved = await answered(chat.id, 6);
  expect(JSON.parse(moved.messages[5].body)).toEqual(
    workspace(folder, "worktree"),
  );
  expect(moved.sessions?.antigravity?.thread).not.toBe(original);
});

it("reports a failed ACP start in the worktree and retries there with a new session", async () => {
  const folder = await existingWorktree();
  const failure = join(folder, ".fail-acp");
  await writeFile(failure, "");
  const chat = await thread();
  await send(chat.id, "inspect the original workspace");
  await answered(chat.id, 2);

  await send(chat.id, "start the worktree move");
  const failed = await answered(chat.id, 6);
  expect(failed.messages[5]).toMatchObject({
    status: "failed",
    error: expect.stringContaining("Workspace could not open"),
  });
  expect(failed.worktree?.path).toBe(folder);
  expect(failed.sessions?.antigravity?.thread).toBeUndefined();
  expect(git("status", "--porcelain")).toBe("");

  await chats.dispose();
  handler = new StartedThreads(restart());
  await rm(failure);
  await send(chat.id, "inspect after reconnect");
  expect(JSON.parse((await answered(chat.id, 8)).messages[7].body)).toEqual(
    workspace(folder, "worktree"),
  );
});

it.each(["Move to worktree", "branch picker"])(
  "starts a new session when %s changes the working folder",
  async (action) => {
    const chat = await thread();
    await send(chat.id, "inspect the original workspace");
    const before = await answered(chat.id, 2);
    if (action === "Move to worktree") {
      await chats.worktrees.move(chat.id);
    } else {
      await existingWorktree();
      await chats.worktrees.branches.workOn(chat.id, "feature");
    }
    const folder = (await chats.get(chat.id)).worktree!.path!;
    await writeFiles(folder, "worktree");
    await send(chat.id, "inspect after reconnect");
    const moved = await answered(chat.id, 4);
    expect(JSON.parse(moved.messages[3].body)).toEqual(
      workspace(folder, "worktree"),
    );
    expect(moved.sessions?.antigravity?.thread).not.toBe(
      before.sessions?.antigravity?.thread,
    );
  },
);

it("leaves the agent's worktree session behind when returning to the checkout", async () => {
  const folder = await existingWorktree();
  const chat = await thread();
  await send(chat.id, "start the worktree move");
  const moved = await answered(chat.id, 4);
  expect(JSON.parse(moved.messages[3].body)).toEqual(
    workspace(folder, "worktree"),
  );

  await chats.worktrees.branches.workOn(chat.id, "main");
  await send(chat.id, "inspect after reconnect");
  const back = await answered(chat.id, 6);
  expect(JSON.parse(back.messages[5].body)).toEqual(
    workspace(repo, "checkout"),
  );
});

it("keeps the session when a branch switch stays in the same folder", async () => {
  git("branch", "other");
  const chat = await thread(true);
  await send(chat.id, "inspect the original workspace");
  const before = await answered(chat.id, 2);
  const original = before.sessions?.antigravity?.thread;
  expect(original).toBeTruthy();

  await chats.worktrees.branches.workOn(chat.id, "other");
  await send(chat.id, "inspect after reconnect");
  const after = await answered(chat.id, 4);
  expect(after.worktree?.path).toBe(before.worktree?.path);
  expect(after.worktree?.branch).toBe("other");
  expect(after.sessions?.antigravity?.thread).toBe(original);
});

it("recovers after a dead reply process prevents a move", async () => {
  const folder = await existingWorktree();
  const chat = await thread();
  await send(chat.id, "inspect the original workspace");
  const before = await answered(chat.id, 2);
  const parentId = before.messages[1].id;
  await send(chat.id, "simulate a crash", { parentId });
  const crashed = await answered(chat.id, 4);
  expect(crashed.messages[3].status).toBe("failed");

  await send(chat.id, "try moving when shutdown fails");
  const rejected = await answered(chat.id, 6);
  expect(rejected.messages[5].status).toBe("complete");
  expect(rejected.messages[5].body).toContain(
    "exited before its tree could be stopped",
  );
  expect(rejected.worktree).toBeUndefined();

  await send(chat.id, "inspect after reconnect", { parentId });
  const retry = await answered(chat.id, 8);
  expect(retry.messages[7].status).toBe("complete");
  expect(JSON.parse(retry.messages[7].body)).toEqual(
    workspace(repo, "checkout"),
  );

  await send(chat.id, "start the worktree move");
  const moved = await answered(chat.id, 12);
  expect(moved.worktree?.path).toBe(folder);
  expect(JSON.parse(moved.messages[11].body)).toEqual(
    workspace(folder, "worktree"),
  );
});

it("refuses a reply move without cancelling it when the main process already crashed", async () => {
  const chat = await thread();
  await send(chat.id, "inspect the original workspace");
  const before = await answered(chat.id, 2);
  const parentId = before.messages[1].id;
  await send(chat.id, "simulate a crash");
  expect((await answered(chat.id, 4)).messages[3].status).toBe("failed");

  await send(chat.id, "try moving when shutdown fails", { parentId });
  const rejected = await answered(chat.id, 6);
  expect(rejected.messages[5].status).toBe("complete");
  expect(rejected.messages[5].body).toContain(
    "exited before its tree could be stopped",
  );
  expect(rejected.worktree).toBeUndefined();

  await send(chat.id, "inspect after reconnect", { parentId });
  const followUp = await answered(chat.id, 8);
  expect(followUp.messages[7].status).toBe("complete");
  expect(JSON.parse(followUp.messages[7].body)).toEqual(
    workspace(repo, "checkout"),
  );
});
