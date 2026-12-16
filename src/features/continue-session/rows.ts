import { agentName } from "../../../shared/agents";
import type { CommandOption } from "../../../shared/commands";
import { errorMessage } from "../../../shared/error-message";
import {
  continuesAsCopy,
  terminalAgents,
  vsCodeChat,
  type TerminalSession,
} from "../../../shared/terminal-sessions";
import { timeAgo } from "../../lib/relative-date";
import type { ChatWay } from "./chat-way";

const when = (updated: number) =>
  Date.now() - updated < 60_000
    ? "just now"
    : timeAgo(new Date(updated).toISOString());

/** The muted note on where a session came from, when it isn't already in Relay. */
function from(session: TerminalSession, way: ChatWay) {
  if (session.app)
    return `from the ${agentName(session.provider)} app, continues as a copy`;
  if (vsCodeChat(session) && way === "original")
    return "from VS Code, continues the chat itself";
  if (session.vscode) return "from VS Code, continues as a copy";
  if (session.live) return "open in a terminal, continues as a copy";
  return continuesAsCopy(session) ? "continues as a copy" : undefined;
}

/** What a session already in Relay goes on as; picking it opens that thread. */
function inRelay(session: TerminalSession) {
  if (session.chatCopies) return "in Relay as a copy";
  // A VS Code chat could be either, so it says which.
  if (vsCodeChat(session)) return "in Relay as the chat itself";
  return "in Relay";
}

/**
 * Whether picking the session opens its thread in Relay. A VS Code Codex chat
 * Relay only has a copy of starts a thread of its own when Settings ask
 * /resume to carry on the chat itself.
 */
export function opensItsThread(session: TerminalSession, way: ChatWay) {
  if (!session.chatId) return false;
  const carriesOnTheChatItself = vsCodeChat(session) && way === "original";
  return !(session.chatCopies && carriesOnTheChatItself);
}

/** The muted line under a session's title; `way` is how a VS Code Codex chat goes on. */
export function sessionDetail(
  session: TerminalSession,
  way: ChatWay = "original",
) {
  return [
    agentName(session.provider),
    when(session.updated),
    `${session.turns} ${session.turns === 1 ? "turn" : "turns"}`,
    session.accountLabel,
    opensItsThread(session, way) ? inRelay(session) : from(session, way),
  ]
    .filter(Boolean)
    .join(" · ");
}

const AGENT_WORDS = new Set(
  terminalAgents.map((a) => agentName(a).toLocaleLowerCase()),
);

/** Whether a typed word names where the session ran; undefined when it names nothing. */
function surfaceMatches(session: TerminalSession, word: string) {
  if (word === "app") return !!session.app;
  if (word === "vscode") return !!session.vscode;
  if (word === "terminal") return !session.app && !session.vscode;
  return undefined;
}

/** Whether one typed word matches an agent's name, where it ran, or its title. */
function matchesWord(session: TerminalSession, title: string, word: string) {
  if (word === "chatgpt") return session.provider === "codex" && !!session.app;
  if (AGENT_WORDS.has(word))
    return agentName(session.provider).toLocaleLowerCase() === word;
  const surface = surfaceMatches(session, word);
  return surface ?? title.includes(word);
}

/**
 * Sessions matching every word typed. An agent's name, "app", "vscode" or
 * "terminal" picks where the session ran (`/resume codex app …`). "chatgpt"
 * aliases the Codex desktop app (`/resume chatgpt …`); other words search
 * the title.
 */
export function matchingSessions(sessions: TerminalSession[], search: string) {
  const words = search.toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return sessions.filter((session) => {
    const title = session.title.toLocaleLowerCase();
    return words.every((word) => matchesWord(session, title, word));
  });
}

export const sessionKey = (session: Pick<TerminalSession, "provider" | "id">) =>
  `${session.provider}:${session.id}`;

/** Options that only say why there's nothing to pick. */
export const NONE = ":none";
export const LOOKING = ":looking";
export const FAILED = ":failed";

export const notice = (
  value: string,
  label: string,
  description?: string,
): CommandOption => ({ value, label, description, source: "" });

/** The `/resume` menu for the last lookup: its sessions, why it failed, or that it's still going. */
export function listingOptions(
  lookup: { sessions?: TerminalSession[]; error?: unknown },
  query: string,
  where: string,
  projectName: string,
  way: ChatWay = "original",
  worktreeBlocked = false,
): CommandOption[] {
  if (lookup.sessions)
    return sessionOptions(
      lookup.sessions,
      query,
      where,
      projectName,
      way,
      worktreeBlocked,
    );
  if (lookup.error)
    return [
      notice(FAILED, "Couldn't look for sessions", errorMessage(lookup.error)),
    ];
  return [notice(LOOKING, "Looking for sessions…")];
}

/** The short word before a row's title: the app it came from, or the terminal. */
function source(session: TerminalSession) {
  if (session.app) return `${agentName(session.provider)} app`;
  if (session.vscode) return "VS Code";
  return "Terminal";
}

/** A session's row; a VS Code Codex chat goes on the way Settings set. */
function sessionRow(
  session: TerminalSession,
  where: string,
  way: ChatWay,
  worktreeBlocked: boolean,
): CommandOption {
  const needsCheckout =
    worktreeBlocked &&
    way === "original" &&
    vsCodeChat(session) &&
    !opensItsThread(session, way);
  const lead = needsCheckout
    ? "Pick Current checkout to continue the original · "
    : where;
  return {
    value: sessionKey(session),
    label: session.title,
    description: lead + sessionDetail(session, way),
    source: source(session),
    terminal: true,
  };
}

/** The `/resume` menu's rows for the sessions matching `query`; `where` leads each one's detail. */
export function sessionOptions(
  sessions: TerminalSession[],
  query: string,
  where: string,
  projectName: string,
  way: ChatWay = "original",
  worktreeBlocked = false,
): CommandOption[] {
  const found = matchingSessions(sessions, query).map((s) =>
    sessionRow(s, where, way, worktreeBlocked),
  );
  if (found.length || query) return found;
  return [
    notice(
      NONE,
      "No sessions to resume",
      `No saved sessions found in ${projectName}`,
    ),
  ];
}
