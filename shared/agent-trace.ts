// How an agent turn reads while it runs and once it ends, shared by the
// desktop's AgentTurn and the phone app so both tell a turn the same way.
import type { AgentActivity, AgentTrace, ChatMessage } from "./projects";
import { summarizeActivity } from "./activity-labels";
import { isImagePath } from "./answer-images";
import { isQuestionCall } from "./asked-questions";

/**
 * A turn's events in order; saves from before traces kept only the calls.
 * Async questions render as their own card and Q&A row, so older transcripts'
 * plain-text duplicate commentary (sharing the question group's id) stays out.
 */
export function traceOf(message: ChatMessage): AgentTrace[] {
  const entries =
    message.trace ??
    (message.activity ?? []).map((activity) => ({
      kind: "activity" as const,
      id: activity.id,
      activity,
    }));
  if (!message.questions?.length) return entries;
  const questionIds = new Set(message.questions.map((q) => q.id));
  return entries.filter(
    (entry) => !(entry.kind === "commentary" && questionIds.has(entry.id)),
  );
}

/** The picture a call looked at or made, by path. */
export const imagePath = (a: AgentActivity) =>
  a.image ?? (a.kind === "read" && isImagePath(a.label) ? a.label : undefined);

/** A call that looks at or made an image Relay can show; it's still running or done. */
export const looksAtImage = (a: AgentActivity) =>
  (a.status === "running" || a.status === "complete") &&
  imagePath(a) !== undefined;

/** The image a finished call looked at or made, which the desktop hands out for its turn. */
export const imageRead = (a: AgentActivity) =>
  looksAtImage(a) && a.status === "complete" ? imagePath(a) : undefined;

/** Takes the calls subagents made out of the trace, keyed by the agent call that ran them. */
function nestSubagents(entries: AgentTrace[]) {
  const ids = new Set(entries.map((e) => e.id));
  const calls = new Map<string, AgentActivity[]>();
  const shown = entries.filter((e) => {
    if (e.kind !== "activity") return true;
    const parent = e.activity.parentId;
    // An orphan, its agent row dropped from a full trace, stays in line.
    if (!parent || !ids.has(parent)) return true;
    const nested = calls.get(parent);
    if (nested) nested.push(e.activity);
    else calls.set(parent, [e.activity]);
    return false;
  });
  return { shown, calls };
}

type TracePart =
  | { kind: "commentary"; id: string; text: string }
  | { kind: "run"; id: string; activity: AgentActivity[] };

/** The line under a stopped turn, which only claims output was kept when there is some. */
export const stoppedNote = (message: ChatMessage) =>
  message.body.trim() || traceOf(message).length || message.changes?.length
    ? "Stopped · partial output kept"
    : "Stopped";

/** Consecutive tool calls become one run; commentary splits them, and a
 * question to you stands as a run of its own. */
export function groupTrace(entries: AgentTrace[]) {
  const parts: TracePart[] = [];
  for (const entry of entries) {
    if (entry.kind === "commentary") {
      parts.push(entry);
      continue;
    }
    const last = parts.at(-1);
    if (
      last?.kind === "run" &&
      !isQuestionCall(entry.activity) &&
      !isQuestionCall(last.activity[0]!)
    )
      last.activity.push(entry.activity);
    else parts.push({ kind: "run", id: entry.id, activity: [entry.activity] });
  }
  return parts;
}

/** Everything a turn's heading and trace are drawn from. */
export function readTurn(message: ChatMessage) {
  const live = message.status === "streaming";
  const entries = traceOf(message);
  const { shown, calls } = nestSubagents(entries);
  // The agent's own calls; a subagent's are counted by its agent row.
  const activity = shown.flatMap((e) =>
    e.kind === "activity" ? [e.activity] : [],
  );
  const current = live
    ? [...activity].reverse().find((a) => a.status === "running")
    : undefined;
  return {
    live,
    entries,
    shown,
    calls,
    activity,
    current,
    /** Between calls with nothing written yet: the thinking line shows. */
    thinking: live && !current && !message.body,
  };
}

/**
 * What a turn's heading says. Open while live, it's the whole run and stays
 * still; folded, it stands in for the one live row.
 */
export type TurnHeading =
  | { kind: "working" }
  | { kind: "call"; activity: AgentActivity }
  | { kind: "writing" }
  | { kind: "thinking" }
  | { kind: "done"; text: string; last?: AgentActivity };

export function turnHeading(
  message: ChatMessage,
  expanded: boolean,
  turn: ReturnType<typeof readTurn> = readTurn(message),
): TurnHeading {
  if (!turn.live)
    return {
      kind: "done",
      text:
        summarizeActivity(turn.activity, message.traceDropped) || "Thought",
      last: turn.activity.at(-1),
    };
  if (expanded) return { kind: "working" };
  if (turn.current) return { kind: "call", activity: turn.current };
  return message.body ? { kind: "writing" } : { kind: "thinking" };
}

const thinkingWords = [
  "Thinking",
  "Pondering",
  "Mulling it over",
  "Noodling",
  "Ruminating",
  "Percolating",
  "Cogitating",
  "Brewing",
  "Tinkering",
  "Musing",
  "Scheming",
  "Untangling",
  "Marinating",
  "Puzzling",
  "Chewing on it",
  "Connecting dots",
];

const hash = (text: string) =>
  [...text].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 7) >>> 0;

/**
 * The turn's word for this six-second window: the same on every remount, so
 * the line coming and going around each call doesn't reshuffle it.
 */
export const thinkingWord = (seed: string, now = Date.now()) =>
  thinkingWords[
    hash(`${seed}:${Math.floor(now / 6000)}`) % thinkingWords.length
  ]!;
