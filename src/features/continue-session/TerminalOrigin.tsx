import {
  opensInVsCode,
  type FromTerminal,
} from "../../../shared/terminal-sessions";
import { agentName } from "../../../shared/agents";
import type { ChatSummary } from "../../../shared/projects";
import { OpenInVsCode } from "./OpenInVsCode";

/** Where the session came from, and what keeps its original. */
function origin({ app, vscode, open, provider }: FromTerminal) {
  if (app)
    return {
      what: `a ${agentName(provider)} app session`,
      keeps: "the app keeps the original",
      from: "the app",
    };
  if (vscode)
    return {
      what: "a VS Code session",
      keeps: "VS Code keeps the original",
      from: "VS Code",
    };
  if (open)
    return {
      what: "a session still open in a terminal",
      keeps: "the terminal keeps the original",
      from: "the terminal",
    };
  return {
    what: "a terminal session",
    keeps: "the original stays as it was",
    from: "the terminal",
  };
}

function note(from: FromTerminal) {
  if (from.how === "resumed" && from.vscode)
    return "Continues your VS Code chat · VS Code shows the same conversation";
  if (from.how === "resumed") return "Continued from a terminal session";
  const held = origin(from);
  return from.how === "forked"
    ? `Forked from ${held.what} · ${held.keeps}`
    : `Copied from ${held.what} · the agent reads it as text`;
}

/** The note under a terminal session's conversation, where the thread takes over. */
export function terminalOriginNote(chat: ChatSummary, from: FromTerminal) {
  return {
    text: note(from),
    title: `Brought over from ${agentName(from.provider)} session ${from.session}. Not shown from ${origin(from).from}: thinking, images, subagents' own transcripts, local command output, and each turn's changes.`,
    ...(opensInVsCode(chat)
      ? { action: <OpenInVsCode chatId={chat.id} /> }
      : {}),
  };
}
