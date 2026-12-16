import { z } from "zod";

/** The agents whose terminal sessions a thread can continue. */
export const terminalAgents = ["claude", "codex"] as const;
export type TerminalAgent = (typeof terminalAgents)[number];

/**
 * A session whose file changed this recently still has a terminal on it.
 * Claude Code also lists the sessions its running processes hold, so a quiet
 * one counts too; Codex says nothing of the sort.
 */
export const LIVE_WINDOW = 60_000;

/** A Claude Code or Codex session started in a terminal, an app or an editor in the project's folder. */
export interface TerminalSession {
  provider: TerminalAgent;
  id: string;
  /** Its name, else its first prompt. */
  title: string;
  /** When its file last changed. */
  updated: number;
  /** Prompts the user sent in it. */
  turns: number;
  /** The account whose folder holds it. */
  account: string;
  /** That account's name, when the agent has more than one. */
  accountLabel?: string;
  /** A terminal had it open when listed, as far as can be told. */
  live: boolean;
  /** Started in the agent's own app (Claude or Codex), which can carry on with it any time. */
  app?: true;
  /** Started in the agent's VS Code extension, which can keep the session open. */
  vscode?: true;
  /** The thread that already continues it. */
  chatId?: string;
  /** That thread works in a copy of the session, not the session itself. */
  chatCopies?: true;
}

/**
 * Whether a thread carries on in a copy of the session rather than the
 * session itself: always for Codex, which can't say whether a terminal still
 * holds it, for a Claude session a terminal holds, and for one from the
 * agent's app or editor, which keeps it in its list.
 */
export const continuesAsCopy = (
  session: Pick<TerminalSession, "provider" | "live" | "app" | "vscode">,
) =>
  session.provider === "codex" ||
  session.live ||
  !!session.app ||
  !!session.vscode;

/** Where VS Code's Codex extension opens a Codex thread, list or no list. */
export const codexInVsCodeUrl = (threadId: string) =>
  `vscode://openai.chatgpt/local/${encodeURIComponent(threadId)}`;

/** Where VS Code's Claude Code extension opens a Claude session in its workspace window. */
export const claudeInVsCodeUrl = (sessionId: string) =>
  `vscode://anthropic.claude-code/open?session=${encodeURIComponent(sessionId)}`;

/** A Codex or Claude chat from VS Code, which Relay can carry on itself as well as copy. */
export const vsCodeChat = (
  session: Pick<TerminalSession, "provider" | "vscode">,
) => !!session.vscode;

/** A Codex chat from VS Code, which Relay can carry on itself as well as copy. */
export const vsCodeCodexChat = (
  session: Pick<TerminalSession, "provider" | "vscode">,
) => session.provider === "codex" && !!session.vscode;

/** Whether the thread carries on a VS Code chat itself (Codex or Claude), not a copy of it. */
export const carriesVsCodeChat = (from: FromTerminal | undefined) =>
  !!from && vsCodeChat(from) && from.how === "resumed";

/** Whether the thread carries on a VS Code Codex chat itself, not a copy of it. */
export const carriesVsCodeCodexChat = (from: FromTerminal | undefined) =>
  !!from && vsCodeCodexChat(from) && from.how === "resumed";

/**
 * Whether this thread's conversation is shared with VS Code: either it carries
 * on a VS Code chat itself (Codex or Claude), or Relay handed a Codex thread
 * over via Continue in VS Code.
 */
export function sharedWithVsCode(thread: {
  fromTerminal?: FromTerminal;
  openedInVsCode?: true;
}) {
  return carriesVsCodeChat(thread.fromTerminal) || !!thread.openedInVsCode;
}

/**
 * Whether VS Code can open the thread's conversation:
 * - A VS Code Codex or Claude chat carried on as the original, or a copy once
 *   its agent has created a session here.
 */
export function opensInVsCode(thread: {
  fromTerminal?: FromTerminal;
  hasCodexSession?: true;
  hasClaudeSession?: true;
}) {
  const from = thread.fromTerminal;
  if (!from || !vsCodeChat(from)) return false;
  if (from.provider === "claude")
    return from.how === "resumed" || !!thread.hasClaudeSession;
  return from.how === "resumed" || !!thread.hasCodexSession;
}

/** Whether Relay checks VS Code for new turns on the thread's conversation. */
export function catchesUpFromVsCode(thread: {
  fromTerminal?: FromTerminal;
  hasCodexSession?: true;
  hasClaudeSession?: true;
  openedInVsCode?: true;
}) {
  return (
    carriesVsCodeChat(thread.fromTerminal) ||
    (!!thread.openedInVsCode &&
      (!!thread.hasCodexSession || !!thread.hasClaudeSession))
  );
}

/** A session's app or editor markers, for a list row or a thread's record. */
export const sessionOrigin = (origin: { app?: true; vscode?: true }) => ({
  ...(origin.app ? { app: true as const } : {}),
  ...(origin.vscode ? { vscode: true as const } : {}),
});

export const terminalSessionPickSchema = z
  .object({
    provider: z.enum(terminalAgents),
    session: z.string().regex(/^[A-Za-z0-9-]{8,80}$/),
    /**
     * Carry on a Codex chat from VS Code itself rather than a copy of it.
     * Codex lets one program at a time write to it, so the two can't clash.
     */
    original: z.literal(true).optional(),
  })
  .strict();
export type TerminalSessionPick = z.infer<typeof terminalSessionPickSchema>;

/** Where a thread continued from: a terminal session, resumed or forked. */
export interface FromTerminal {
  provider: TerminalAgent;
  session: string;
  /**
   * `forked`: the agent carries on in a copy cut after the last finished
   * answer (see `continuesAsCopy`). `text`: a copy with no such answer, so
   * the agent gets the conversation as text.
   */
  how: "resumed" | "forked" | "text";
  /** A terminal had it open when it was brought over. */
  open: boolean;
  /** It came from the agent's own app. */
  app?: true;
  /** It came from the agent's VS Code extension. */
  vscode?: true;
  /** The last message brought over from the terminal. */
  through: string;
}
