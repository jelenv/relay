// Codex keeps each session as `<home>/sessions/YYYY/MM/DD/rollout-…-<id>.jsonl`:
// `session_meta` first, then what happened, turn by turn. Its app server's
// `thread/read` returns the same, but a long session's answer outgrows the
// frame Relay allows, so the file is read instead.
import { fileURLToPath } from "node:url";
import type { AgentActivity, ChatMessage } from "../../shared/projects";
import { codexActivity } from "../agents/activity";
import { eachLine, headLines, parsed } from "./scan";
import { Transcript, type Imported } from "./transcript";

/** Where a session ran and whether it came from the `codex` command, the Codex app or its VS Code extension. */
export async function codexOrigin(path: string) {
  let lines = await headLines(path);
  // `session_meta` carries the base instructions; a long set outgrows the usual read.
  if (!lines.length) lines = await headLines(path, 1024 * 1024);
  const meta = parsed(lines[0] ?? "");
  const payload = meta?.type === "session_meta" ? meta.payload : undefined;
  if (typeof payload?.cwd !== "string" || typeof payload.id !== "string")
    return;
  return {
    id: payload.id as string,
    cwd: payload.cwd as string,
    ...codexSessionOrigin(payload),
  };
}

/** Older app chats have no originator; their vscode source predates codex-tui. */
export function codexSessionOrigin(payload: {
  originator?: unknown;
  source?: unknown;
}) {
  // A subagent's source is an object; a chat's is one of these strings.
  const chatSource = payload.source === "cli" || payload.source === "vscode";
  const fromTui = payload.originator === "codex-tui";
  const fromDesktop =
    payload.originator === "Codex Desktop" ||
    (payload.originator == null && payload.source === "vscode");
  // The VS Code extension sets CODEX_INTERNAL_ORIGINATOR_OVERRIDE to "codex_vscode".
  // Its MCP and subagent helpers set the same originator but not a chat's source.
  const fromVsCode =
    payload.originator === "codex_vscode" && payload.source === "vscode";
  return {
    // The TUI says "vscode" as its source since 0.160 and older ones said "cli",
    // so the originator decides.
    terminal:
      (fromTui && chatSource) ||
      (payload.source === "cli" && payload.originator !== "relay"),
    ...(fromDesktop && chatSource ? { app: true as const } : {}),
    ...(fromVsCode ? { vscode: true as const } : {}),
  };
}

export const codexText = (content: unknown) =>
  Array.isArray(content)
    ? content
        .flatMap((part) =>
          part && typeof part.text === "string"
            ? [part.text as string]
            : part?.type === "image" ||
                part?.type === "local_image" ||
                part?.type === "localImage"
              ? ["(image)"]
              : [],
        )
        .join("\n")
        .trim()
    : "";

/** A session's first prompt and how many it holds. */
export async function codexSummary(path: string) {
  let first = "";
  let turns = 0;
  let currentTurn: string | undefined;
  const counted = new Set<string>();
  await eachLine(
    path,
    ['"type":"task_started"', '"type":"UserMessage"', '"type":"user_message"'],
    (line) => {
      const payload = parsed(line)?.payload;
      if (payload?.type === "task_started") {
        if (typeof payload.turn_id === "string") currentTurn = payload.turn_id;
        return;
      }
      if (payload?.item?.type === "UserMessage") {
        const id =
          typeof payload.turn_id === "string" ? payload.turn_id : currentTurn;
        if (id && counted.has(id)) return;
        if (id) counted.add(id);
        turns++;
        first ||= codexText(payload.item.content);
      } else if (payload?.type === "user_message") {
        if (currentTurn && counted.has(currentTurn)) return;
        if (currentTurn) counted.add(currentTurn);
        turns++;
        first ||= String(payload.message ?? "").trim();
      }
    },
  );
  return { first, turns };
}

/** Names given to sessions, by id; the latest line for an id wins. */
export async function codexNames(index: string) {
  const names = new Map<string, string>();
  await eachLine(index, ['"thread_name"'], (line) => {
    const entry = parsed(line);
    if (typeof entry?.id === "string" && typeof entry.thread_name === "string")
      names.set(entry.id, entry.thread_name);
  });
  return names;
}

const path = (value: unknown) =>
  typeof value === "string" && value.startsWith("file:")
    ? fileURLToPath(value)
    : value;

/** A rollout item as the app server names it, so it reads like a live turn's. */
function liveItem(item: Record<string, any>): unknown {
  const status = item.status === "failed" ? "failed" : "completed";
  switch (item.type) {
    case "CommandExecution": {
      const command = Array.isArray(item.command)
        ? // A shell call is ["/bin/zsh", "-lc", "<command>"], on Windows ["…\\powershell.exe", "-Command", "<command>"].
          item.command.length === 3 &&
          /^(?:-lc|-command|\/c)$/i.test(item.command[1])
          ? item.command[2]
          : item.command.join(" ")
        : item.command;
      return {
        type: "commandExecution",
        id: item.id,
        command,
        aggregatedOutput: item.aggregated_output ?? item.formatted_output,
        exitCode: item.exit_code,
        status,
      };
    }
    case "FileChange":
      return {
        type: "fileChange",
        id: item.id,
        changes: Object.keys(item.changes ?? {}).map((p) => ({ path: p })),
        status,
      };
    case "ImageView":
      return { type: "imageView", id: item.id, path: path(item.path) };
    case "Extension":
      if (item.kind === "image_gen.generation")
        return {
          type: "imageGeneration",
          id: item.id,
          savedPath: path(item.savedPath),
          failure: item.failure,
          status,
        };
      return;
    case "McpToolCall":
      return {
        type: "mcpToolCall",
        id: item.id,
        server: item.server,
        tool: item.tool,
        status,
      };
  }
}

function activityOf(item: Record<string, any>): AgentActivity | undefined {
  if (typeof item.id !== "string") return;
  if (item.type === "Extension" && typeof item.query === "string")
    return {
      id: item.id.slice(0, 180),
      kind: "web",
      label: item.query.slice(0, 500),
      status: "complete",
    };
  return codexActivity("item/completed", liveItem(item));
}

const time = (line: Record<string, any>) => {
  const at = Date.parse(line.timestamp);
  return Number.isFinite(at) ? at : 0;
};

/** The lines of a rollout a transcript is read from. */
async function transcriptLines(file: string) {
  const lines: Record<string, any>[] = [];
  await eachLine(
    file,
    [
      '"item_completed"',
      '"task_complete"',
      '"turn_aborted"',
      '"turn_context"',
      '"task_started"',
      '"user_message"',
      '"agent_message"',
    ],
    (line) => {
      const entry = parsed(line);
      if (entry) lines.push(entry);
    },
  );
  return itemLines(lines);
}

/**
 * The lines with every turn told in `item_completed` items. Codex before
 * 0.172, which VS Code's extension still bundles, wrote a turn's prompt and
 * answers as `user_message` and `agent_message` events instead, and its tool
 * calls as scripts the thread can't show; those turns keep what was said.
 */
function itemLines(lines: Record<string, any>[]) {
  const itemTurns = new Set(
    lines.flatMap((l) =>
      l.payload?.type === "item_completed" ? [l.payload.turn_id] : [],
    ),
  );
  let turn: unknown;
  let said = 0;
  return lines.flatMap((line) => {
    const payload = line.payload ?? {};
    if (payload.type === "task_started") turn = payload.turn_id;
    const spokenEvent =
      payload.type === "user_message" || payload.type === "agent_message";
    if (!spokenEvent) return [line];
    if (typeof turn !== "string" || itemTurns.has(turn)) return [];
    const text = [{ type: "Text", text: String(payload.message ?? "") }];
    const item =
      payload.type === "user_message"
        ? { type: "UserMessage", content: text }
        : {
            type: "AgentMessage",
            id: `said-${turn}-${said++}`,
            phase: payload.phase,
            content: text,
          };
    return [
      { ...line, payload: { type: "item_completed", turn_id: turn, item } },
    ];
  });
}

/** The conversation in a rollout; a finished turn's id is where a fork can cut it. */
export async function codexHistory(file: string, session: string) {
  return codexTranscript(await transcriptLines(file), session);
}

/** A finished turn in a Codex thread's file, as thread messages. */
export interface CodexTurn {
  id: string;
  startedAt: number;
  messages: ChatMessage[];
}

/** The finished turns a Codex thread's file holds, oldest first. */
export async function codexTurns(
  file: string,
  session: string,
): Promise<CodexTurn[]> {
  const byTurn = new Map<string, Record<string, any>[]>();
  const finished = new Set<string>();
  for (const line of await transcriptLines(file)) {
    const turn = line.payload?.turn_id;
    if (typeof turn !== "string") continue;
    if (!byTurn.has(turn)) byTurn.set(turn, []);
    byTurn.get(turn)!.push(line);
    const type = line.payload.type;
    if (type === "task_complete" || type === "turn_aborted") finished.add(turn);
  }
  return [...byTurn]
    .filter(([id]) => finished.has(id))
    .map(([id, lines]) => ({
      id,
      startedAt: time(lines[0]!),
      messages: codexTranscript(lines, session).messages,
    }));
}

export function codexTranscript(
  lines: Record<string, any>[],
  session: string,
): Imported {
  const transcript = new Transcript("codex", session);
  let model = "";
  let turn: string | undefined;
  for (const line of lines) {
    const payload = line.payload ?? {};
    const at = time(line);
    if (line.type === "turn_context") {
      if (typeof payload.model === "string") model = payload.model;
      continue;
    }
    if (line.type !== "event_msg") continue;
    if (payload.type === "task_complete" && payload.turn_id === turn) {
      transcript.turnDone();
      continue;
    }
    if (payload.type === "turn_aborted" && payload.turn_id === turn) {
      transcript.stopped();
      continue;
    }
    if (payload.type !== "item_completed") continue;
    const item = payload.item ?? {};
    if (item.type === "UserMessage") {
      turn = typeof payload.turn_id === "string" ? payload.turn_id : undefined;
      transcript.prompt(codexText(item.content) || "(empty message)", at, turn);
      continue;
    }
    if (payload.turn_id !== turn) continue;
    if (item.type === "AgentMessage") {
      const text = codexText(item.content);
      if (item.phase === "commentary") transcript.commentary(item.id, text, at);
      else transcript.text(item.id, text, at);
    } else {
      const activity = activityOf(item);
      if (activity) transcript.activity(activity, at);
    }
    transcript.model(model);
    if (typeof turn === "string") transcript.canCut(turn);
  }
  return transcript.done();
}
