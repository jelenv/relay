import type { AgentProvider } from "../agents";
import { imageRead } from "../agent-trace";
import type { TurnModel } from "../turn-model";
import type { WatchNote } from "../watch";
import type { SentSkill } from "../skill-mentions";
import type { AgentQuestion } from "../agent-modes";
import type { AskedQuestion } from "../asked-questions";
import type { HtmlRender } from "../html-render";
import type { TurnPreview } from "../preview";
import type { Streamed, UsageTokens } from "../usage";
import type { ResumeSettings } from "./send";
import type { ElsewhereEdits } from "../elsewhere";
import type { ImportOffer } from "../import-offer";
import type { SecretRequest } from "../secret-request";

export interface PageAnswer {
  title: string;
  skipped?: true;
}

/** The one question an asked page (ask_html) carries, under which its answer is kept. */
export const PAGE_QUESTION_ID = "page";

/** A question the agent leaves open while it keeps working. */
export interface AsyncAgentQuestions {
  id: string;
  /**
   * Asked with a page (ask_html): the answer is what the page handed back, as
   * JSON, under PAGE_QUESTION_ID; none there means skipped. `questions` then
   * holds one plain question, for phones too old to show the page.
   */
  page?: HtmlRender;
  /**
   * Asked for a secret (request_secret): `answers` holds SECRET_SAVED under
   * SECRET_QUESTION_ID once the user gave it, never the value; none there
   * means declined. `questions` then holds one hidden question.
   */
  secret?: SecretRequest;
  questions: AgentQuestion[];
  answers?: Record<string, string[]>;
  /** The saved reply carrying these answers; its delivery status belongs here. */
  answerMessageId?: string;
  /** Hidden by the user; can be reopened without answering or stopping the agent. */
  dismissed?: boolean;
}

/** How full the provider session's context window was after this answer. */
export interface ContextUsage {
  usedTokens: number;
  maxTokens?: number;
  /** Tokens processed across the whole session, when the provider reports it. */
  totalTokens?: number;
  /** When the newest request last touched the provider's prompt cache. */
  cache?: PromptCache;
}

/** Each cache hit restarts the entry's lifetime, so it goes cold `ttlMs` after `at`. */
export interface PromptCache {
  at: number;
  ttlMs: number;
}

/** Local marker: the outgoing agent's note for the one taking over, or Relay's when it couldn't write one. */
interface AgentHandoff {
  from: AgentProvider;
  to: AgentProvider;
  /** The note is for another computer, where `to` carries on. */
  computer?: string;
  /** `from` couldn't write the note, so Relay made it from the thread's record. */
  byRelay?: boolean;
}

/** What a reloaded session's agent loaded that its old process hadn't, and what it no longer has. */
export interface NameChanges {
  added: string[];
  removed: string[];
}

/** Local marker: the agent's process was restarted on the same session. Each list is left out when the agent couldn't say. */
export interface SessionReload {
  /** The agent rebuilt configuration across all projects in its shared service. */
  scope?: "service";
  skills?: NameChanges;
  agents?: NameChanges;
}

/** Local marker: a project's worktree command ran in the thread's worktree. */
export interface WorktreeCommandRun {
  /** Setup runs before a new worktree's first turn; teardown before Relay removes it. */
  kind: "setup" | "teardown";
  command: string;
  /** The tail of what it printed, stdout and stderr together. */
  output: string;
  /** Ignored files `.worktreeinclude` copied in, for setup. */
  copied?: string[];
  exitCode?: number;
  /** It ended without exiting by itself. */
  stopped?: "timeout" | "cancelled";
}

export interface ChatMessage {
  /** The exact composer settings a user message went to its agent with. */
  sentSettings?: ResumeSettings;
  /** Local marker: Relay sent this prompt to resume a stopped answer; shown as a divider. */
  resumed?: boolean;
  /** The prompt Relay sent to start a handed-over thread on the computer that took it; the handoff note's row stands for it. */
  handedOver?: true;
  /** Local marker: this answer compacted the provider session instead of replying. */
  compaction?: boolean;
  /** Local: what a compaction left the agent with, when the provider hands it back readable. */
  compactSummary?: string;
  /** Local: how full the context was when a compaction started; `context` is what it left. */
  compactedFrom?: number;
  /** Local: Relay compacted before a message because the prompt cache had gone cold. */
  compactedCold?: true;
  /** Local: Relay compacted an idle conversation just before its prompt cache expired. */
  compactedIdle?: true;
  handoff?: AgentHandoff;
  reload?: SessionReload;
  worktreeCommand?: WorktreeCommandRun;
  /** Local marker: the agent started this turn itself, e.g. when a background task ended. */
  unprompted?: boolean;
  /** Local: the other Claude session whose message started this unprompted turn. */
  wokenBy?: import("../peer-messages").PeerRef;
  context?: ContextUsage;
  /** Local: dollars this answer cost, as its agent priced it. */
  cost?: number;
  /** Local: what the agent itself wrote and how long writing it took, for its speed; subagents aren't in it. */
  streamed?: Streamed;
  /** Local: the tokens the agent's own requests read and wrote, for its cache hit; subagents aren't in it. */
  tokens?: UsageTokens;
  /** Local: the model and settings this answer ran on. */
  model?: TurnModel;
  /** Local proposed-plan action. */
  proposedPlan?: boolean;
  /** Local marker: the saved Codex session already received this steering prompt. */
  steered?: boolean;
  /** Local: a question reply whose visible record stays with the original question. */
  asyncQuestionAnswer?: boolean;
  /** The question's original assistant message, available before the follow-up starts streaming. */
  questionMessageId?: string;
  /** Answers a page the agent asked with (ask_html); its body is what the agent reads. */
  pageAnswer?: PageAnswer;
  /** Local: a steer sent into the running answer that the agent hasn't picked up yet. */
  unread?: boolean;
  /**
   * Local: a steer whose turn stopped, failed or ended before the agent read
   * it, so its session never got it. The agent's next turn carries it as the
   * request.
   */
  missed?: boolean;
  /**
   * Local marker: a `/btw` question, asked beside the main conversation. It
   * roots a side thread its agent answers without changing anything, and the
   * main session never hears it.
   */
  side?: boolean;
  images?: ChatImage[];
  audio?: ChatAudio[];
  /** Skills picked as pills in the composer; their `$name` mentions show as pills. */
  skills?: SentSkill[];
  activity?: AgentActivity[];
  trace?: AgentTrace[];
  /** Finished calls a long turn's full trace let go of, by kind; failed ones under `failed`. */
  traceDropped?: TraceDropped;
  /** Phones only: how many trace entries a finished turn's copy left out; `messageSteps` has them. */
  stepsLeftOut?: number;
  /** Phones only: what that turn's heading reads with every step, which its copy can't count. */
  stepsSummary?: string;
  /** Questions stay answerable after the turn ends or Relay restarts. */
  questions?: AsyncAgentQuestions[];
  /** Local: the message the person would likely send next, which the composer offers as a draft. */
  prediction?: string;
  /** Local: the composer showed `prediction`, or Escape put it away, which hides it for good. */
  predictionSeen?: "shown" | "dismissed";
  /** Local: what the side check flagged during this turn; see shared/watch. */
  notes?: WatchNote[];
  /** Local: pages the agent showed in its answer with show_html, above its reply. */
  renders?: HtmlRender[];
  /** Local: the thread's preview as this turn's agent left it, under its reply; the latest open wins. */
  preview?: TurnPreview;
  /** Local: what the agent offered to import with offer_import, under its reply. */
  importOffer?: ImportOffer;
  /** Local: files this turn's agent changed in the checkout, from snapshots before and after it. */
  changes?: TurnFileChange[];
  /** Local: files its file tools wrote in other repositories, which `changes` can't see. */
  elsewhere?: ElsewhereEdits[];
  /** Local: where the agent's session stood after this answer, so a side conversation can fork from it. */
  forkPoint?: ForkPoint;
  /** Local: the agent's own id for the turn this answer or prompt was, finished or not. */
  agentTurn?: string;
  /** Local: every Codex turn id this answer ran through (e.g. a multi-turn `/goal`). */
  agentTurns?: string[];
  /** Written in VS Code on the thread's own Codex conversation, and brought in from there. */
  writtenIn?: "vscode";
  /** Local: the turn failed because this agent's login is missing, expired or was revoked. */
  signIn?: AgentProvider;
  ended?: number;
  author?: string;
  authorId?: string;
  /** Local: the thread whose agent sent this message, through Relay's tools; `author` names it. */
  fromThread?: string;
  /** Local: `fromThread` is one this thread started, and this is what it said; see ChildSays. */
  fromChild?: import("./send").ChildSays;
  /** Local: Relay sent this message for one of the user's schedules. */
  scheduled?: import("../schedules").ScheduleMessage;
  /** Local: it asks for a second opinion on this; the body is the prompt its agent got. */
  secondOpinion?: import("../second-opinion").SecondOpinionAsked;
  seq?: number;
  parentId?: string | null;
  pending?: boolean;
  id: string;
  role: "user" | "assistant";
  body: string;
  status: "complete" | "streaming" | "failed" | "cancelled";
  created: number;
  provider: AgentProvider;
  error?: string;
  version: number;
}

/** A provider session and the point in it (a turn, entry or message) to continue from. */
export interface ForkPoint {
  thread: string;
  at: string;
}

export interface TurnFileChange {
  path: string;
  additions: number;
  deletions: number;
  binary?: boolean;
  /** Local: rolled back by this snapshot, which redo restores from. */
  revertedBy?: string;
}

export interface ChatImage {
  id: string;
  name: string;
  mimeType: "image/png" | "image/jpeg" | "image/webp";
  sizeBytes: number;
  browser?: import("../browser-annotations").BrowserAnnotation;
}

export interface ChatAudio {
  id: string;
  name: string;
  mimeType: import("../audio").AudioMimeType;
  sizeBytes: number;
  durationSec?: number;
  peaks?: number[];
}

export interface AgentActivity {
  id: string;
  kind: "command" | "file" | "read" | "search" | "web" | "agent" | "tool";
  label: string;
  /** `stopped`: still running when the turn was stopped. */
  status: "running" | "complete" | "failed" | "stopped";
  detail?: string;
  /** A native question call's readable answers, with secret answers masked. */
  questionAnswers?: AskedQuestion[];
  /** Phones only: how many characters the desktop left out of `detail`; `activityDetail` has them all. */
  detailCut?: number;
  /** The agent call this one ran inside, when a subagent made it. */
  parentId?: string;
  /** A running agent's latest status line, e.g. "Reading auth.ts · 12 tools". */
  progress?: string;
  /** An MCP tool call: which server's tool it was. */
  mcp?: { server: string; tool: string };
  /** The picture the call made, by absolute path; the turn shows it as an image it read. */
  image?: string;
  /** The steps the agent's checklist held after this call (shared/agent-checklist). */
  checklist?: import("../agent-checklist").ChecklistStep[];
  /** The code a call wrote, per file, for its row to show opened (shared/call-actions). */
  written?: WrittenCode[];
  /** Phones only: the call wrote code, left out here; `activityWritten` has it. */
  wroteCode?: true;
  /** Phones only: what the call did, read by the desktop from its command or tool. */
  actions?: import("../call-actions").CallAction[];
}

/**
 * What a call wrote into one file: all of it, the passages it swapped, or a
 * patch. `cut` when it ran past `writtenLimit` and lost its end.
 */
export type WrittenCode = {
  path: string;
  cut?: true;
  /** Nothing kept: the file looks like it holds keys or passwords. */
  secret?: true;
} & (
  | { kind: "whole"; content: string }
  | {
      kind: "swap";
      edits: { old: string; new: string }[];
      /** The file was deleted; its one edit takes out all it held. */
      deleted?: true;
    }
  | { kind: "patch"; diff: string }
);

export type TraceDropped = Partial<
  Record<AgentActivity["kind"] | "failed", number>
>;
/** Private turn events. */
export type AgentTrace =
  | { kind: "commentary"; id: string; text: string }
  | { kind: "activity"; id: string; activity: AgentActivity };
/** Images the agent looked at during a turn, subagents included, by path in first-read order. */
export function turnImages(message: ChatMessage): string[] {
  const calls = message.trace
    ? message.trace.flatMap((e) => (e.kind === "activity" ? [e.activity] : []))
    : (message.activity ?? []);
  return [...new Set(calls.flatMap((a) => imageRead(a) ?? []))];
}

/** Sequenced messages in the thread's order, then ones not yet sequenced by when they were made. */
export const threadOrder = (a: ChatMessage, b: ChatMessage) =>
  a.seq && b.seq
    ? a.seq - b.seq
    : a.seq
      ? -1
      : b.seq
        ? 1
        : a.created - b.created;
export function replyRoot(messages: ChatMessage[], id: string): ChatMessage {
  const seen = new Set<string>();
  let current = messages.find((m) => m.id === id);
  while (current?.parentId) {
    if (seen.has(current.id)) throw new Error("Invalid reply chain.");
    seen.add(current.id);
    current = messages.find((m) => m.id === current!.parentId);
  }
  if (!current)
    throw new Error("Reply target is missing from this conversation.");
  return current;
}

/** The main conversation: everything but replies. A reply whose parent is gone
 * (the phone only holds the latest messages) shows here rather than nowhere. */
export function mainConversation(messages: ChatMessage[]) {
  const ids = new Set(messages.map((m) => m.id));
  return messages.filter((m) => !m.parentId || !ids.has(m.parentId));
}

/** The message a reply chain starts from. Unlike replyRoot, a missing parent
 * or a loop ends the chain where it breaks instead of throwing. */
export function chainRoot(
  byId: Map<string, ChatMessage>,
  message: ChatMessage,
): ChatMessage {
  const seen = new Set<string>();
  let current = message;
  while (current.parentId && !seen.has(current.id)) {
    seen.add(current.id);
    const parent = byId.get(current.parentId);
    if (!parent) break;
    current = parent;
  }
  return current;
}

/** `chainRoot` for a message among `messages`. */
export const rootOf = (messages: ChatMessage[], message: ChatMessage) =>
  chainRoot(new Map(messages.map((m) => [m.id, m])), message);

/** Each reply's side conversation, by the message it starts from. A chain whose
 * start is gone begins at its first message that is left, which stays in the
 * main conversation and so has no entry itself. */
export function replyRoots(messages: ChatMessage[]) {
  const byId = new Map(messages.map((m) => [m.id, m]));
  const roots = new Map<string, string>();
  for (const m of messages) {
    if (!m.parentId) continue;
    const root = chainRoot(byId, m);
    if (root !== m) roots.set(m.id, root.id);
  }
  return roots;
}
