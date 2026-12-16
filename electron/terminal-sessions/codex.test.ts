import { appendFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { writeCodexSession } from "../../tests/fixtures/terminal-sessions";
import {
  codexHistory,
  codexNames,
  codexOrigin,
  codexSummary,
  codexTurns,
} from "./codex";

let home: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "relay-codex-"));
});

afterEach(() => rm(home, { recursive: true, force: true }));

const turns = [
  { prompt: "Find the guard", answer: "In cache.ts." },
  { prompt: "Fix it", answer: "Fixed." },
];

it("tells terminal sessions from Relay's and exec's by their first line", async () => {
  const cli = await writeCodexSession(home, "/repo", "id-cli", turns, {
    source: "cli",
  });
  const tui = await writeCodexSession(home, "/repo", "id-tui", turns, {
    source: "vscode",
    originator: "codex-tui",
  });
  const desktop = await writeCodexSession(home, "/repo", "id-desktop", turns, {
    source: "vscode",
    originator: "Codex Desktop",
  });
  const subagent = await writeCodexSession(
    home,
    "/repo",
    "id-guardian",
    turns,
    {
      source: { subagent: { other: "guardian" } },
      originator: "codex-tui",
      sessionId: "parent-thread-01",
    },
  );
  const relay = await writeCodexSession(home, "/repo", "id-relay", turns, {
    source: "vscode",
    originator: "relay",
  });
  const exec = await writeCodexSession(home, "/repo", "id-exec", turns, {
    source: "exec",
    originator: "codex_exec",
  });
  const vscode = await writeCodexSession(home, "/repo", "id-vscode", turns, {
    source: "vscode",
    originator: "codex_vscode",
  });
  // The extension's MCP and subagent helpers say the same originator, but not a chat's source.
  const vscodeMcp = await writeCodexSession(
    home,
    "/repo",
    "id-vscode-mcp",
    turns,
    { source: "mcp", originator: "codex_vscode" },
  );
  const vscodeSubagent = await writeCodexSession(
    home,
    "/repo",
    "id-vscode-sub",
    turns,
    {
      source: { subagent: { other: "guardian" } },
      originator: "codex_vscode",
      sessionId: "parent-thread-02",
    },
  );
  expect(await codexOrigin(cli)).toEqual({
    id: "id-cli",
    cwd: "/repo",
    terminal: true,
  });
  expect(await codexOrigin(tui)).toEqual({
    id: "id-tui",
    cwd: "/repo",
    terminal: true,
  });
  expect(await codexOrigin(desktop)).toMatchObject({
    terminal: false,
    app: true,
  });
  expect(await codexOrigin(vscode)).toEqual({
    id: "id-vscode",
    cwd: "/repo",
    terminal: false,
    vscode: true,
  });
  // A helper's session_id names its parent; its own id is the thread.
  expect((await codexOrigin(subagent))?.id).toBe("id-guardian");
  expect((await codexOrigin(subagent))?.terminal).toBe(false);
  expect(await codexOrigin(subagent)).not.toHaveProperty("vscode");
  expect((await codexOrigin(relay))?.terminal).toBe(false);
  expect((await codexOrigin(exec))?.terminal).toBe(false);
  expect(await codexOrigin(vscodeMcp)).not.toHaveProperty("vscode");
  expect(await codexOrigin(vscodeSubagent)).not.toHaveProperty("vscode");
});

it("reads a first line longer than the usual head", async () => {
  const path = await writeCodexSession(home, "/repo", "id-long", turns);
  const text = await readFile(path, "utf8");
  const meta = JSON.parse(text.split("\n")[0]!);
  meta.payload.base_instructions.text = "y".repeat(200_000);
  await writeFile(
    path,
    [JSON.stringify(meta), ...text.split("\n").slice(1)].join("\n"),
  );
  expect((await codexOrigin(path))?.cwd).toBe("/repo");
});

it("counts prompts and reads names, the latest per id", async () => {
  const path = await writeCodexSession(home, "/repo", "id-1", turns, {
    name: "Old",
  });
  await appendFile(
    join(home, "session_index.jsonl"),
    JSON.stringify({ id: "id-1", thread_name: "Cache guard" }) + "\n",
  );
  expect(await codexSummary(path)).toEqual({
    first: "Find the guard",
    turns: 2,
  });
  expect(
    (await codexNames(join(home, "session_index.jsonl"))).get("id-1"),
  ).toBe("Cache guard");
});

it("turns a rollout into prompts and answers, cut after the last finished turn", async () => {
  const path = await writeCodexSession(home, "/repo", "id-1", [
    ...turns,
    { prompt: "Still going", answer: "Half", done: false },
  ]);
  const { messages, cut } = await codexHistory(path, "id-1");
  expect(messages.map((m) => [m.role, m.body])).toEqual([
    ["user", "Find the guard"],
    ["assistant", "In cache.ts."],
    ["user", "Fix it"],
    ["assistant", "Fixed."],
    ["user", "Still going"],
    ["assistant", "Half"],
  ]);
  expect(messages[1]).toMatchObject({
    provider: "codex",
    model: { name: "gpt-5.5-codex" },
    trace: [
      { kind: "commentary", id: "c0", text: "Checking (0)." },
      {
        kind: "activity",
        id: "cmd0",
        activity: expect.objectContaining({
          kind: "command",
          label: "rg guard 0",
          detail: "hit 0",
          status: "complete",
        }),
      },
    ],
  });
  expect(cut).toEqual({
    message: messages[3]!.id,
    point: { thread: "id-1", at: "turn-1" },
  });
});

it("reads a turn VS Code's older Codex told in events rather than items", async () => {
  const at = (s: number) =>
    `2026-11-27T22:39:${String(s).padStart(2, "0")}.000Z`;
  const event = (s: number, payload: object) => ({
    timestamp: at(s),
    type: "event_msg",
    payload,
  });
  const file = join(home, "rollout-legacy.jsonl");
  const lines = [
    { timestamp: at(0), type: "session_meta", payload: { id: "legacy-1" } },
    event(1, { type: "task_started", turn_id: "t1" }),
    // The instructions Codex adds go to the model, not into the thread.
    {
      timestamp: at(2),
      type: "response_item",
      payload: { type: "message", role: "user", content: [] },
    },
    event(3, { type: "user_message", message: "What next?\n" }),
    event(4, {
      type: "agent_message",
      phase: "commentary",
      message: "Looking.",
    }),
    event(5, {
      type: "agent_message",
      phase: "final_answer",
      message: "Listen to EP44.",
    }),
    event(6, { type: "task_complete", turn_id: "t1" }),
  ];
  await writeFile(file, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");

  expect(await codexSummary(file)).toEqual({ first: "What next?", turns: 1 });
  const { messages, cut } = await codexHistory(file, "legacy-1");
  expect(messages.map((m) => [m.role, m.body.trim()])).toEqual([
    ["user", "What next?"],
    ["assistant", "Listen to EP44."],
  ]);
  expect(messages[1]?.trace).toMatchObject([
    { kind: "commentary", text: "Looking." },
  ]);
  expect(cut?.point).toEqual({ thread: "legacy-1", at: "t1" });
  expect((await codexTurns(file, "legacy-1")).map((t) => t.id)).toEqual(["t1"]);
});

it("keeps the first prompt and total turn count on a mixed legacy and item rollout", async () => {
  const at = (s: number) =>
    `2026-11-27T22:40:${String(s).padStart(2, "0")}.000Z`;
  const event = (s: number, payload: object) => ({
    timestamp: at(s),
    type: "event_msg",
    payload,
  });
  const file = join(home, "rollout-mixed.jsonl");
  const lines = [
    { timestamp: at(0), type: "session_meta", payload: { id: "mixed-1" } },
    event(1, { type: "task_started", turn_id: "t1" }),
    event(2, { type: "user_message", message: "First in VS Code" }),
    event(3, { type: "task_complete", turn_id: "t1" }),
    event(4, { type: "task_started", turn_id: "t2" }),
    event(5, { type: "user_message", message: "Second in Relay" }),
    event(6, {
      type: "item_completed",
      turn_id: "t2",
      item: {
        type: "UserMessage",
        content: [{ type: "Text", text: "Second in Relay" }],
      },
    }),
    event(7, { type: "task_complete", turn_id: "t2" }),
  ];
  await writeFile(file, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");

  expect(await codexSummary(file)).toEqual({
    first: "First in VS Code",
    turns: 2,
  });
});
