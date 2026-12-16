import type { ChatMessage, ProjectChat } from "../../shared/projects";
import { sharedWithVsCode } from "../../shared/terminal-sessions";
import type { TerminalSessions } from "../terminal-sessions";
import type { ClaudeTurn } from "../terminal-sessions/claude";
import type { CodexTurn } from "../terminal-sessions/codex";
import { codexLockState } from "../vscode-bridge";
import type { ChatCore } from "./core";
import { vsCodeTargetProvider } from "./session-controls";
import { sessionFor } from "./sessions";

type ExternalTurn = Pick<CodexTurn, "id" | "startedAt" | "messages"> & {
  fromRelay?: true;
};

/** The turns the thread already holds, by the agent's own ids. */
function knownTurns(chat: ProjectChat) {
  return new Set(
    chat.messages.flatMap((m) => [
      ...(m.agentTurn ? [m.agentTurn] : []),
      ...(m.agentTurns ?? []),
      // Where a copy was cut: the last turn of the chat it brought over.
      ...(m.forkPoint ? [m.forkPoint.at] : []),
    ]),
  );
}

/**
 * Every finished turn started after Relay began sharing the thread with VS Code
 * that Relay hasn't already recorded, matched by turn id so a Relay turn
 * running ahead of catch-up never drops an earlier VS Code turn.
 */
function newTurns(turns: ExternalTurn[], chat: ProjectChat) {
  const known = knownTurns(chat);
  const since = chat.vsCodeSince ?? chat.created;
  return turns.filter(
    (turn) => !turn.fromRelay && turn.startedAt > since && !known.has(turn.id),
  );
}

async function catchUpClaude(
  core: ChatCore,
  sessions: TerminalSessions,
  chat: ProjectChat,
  id: string,
  claudeSession: string,
) {
  const folder =
    chat.worktree?.path ?? (await core.projects.root(chat.projectId));
  const turns: ClaudeTurn[] = await sessions.claudeSessionTurns(
    folder,
    claudeSession,
  );
  const outside = newTurns(turns, chat);
  const added: ChatMessage[] = outside.flatMap((turn) =>
    turn.messages.map((m) => ({
      ...m,
      agentTurn: turn.id,
      writtenIn: "vscode" as const,
    })),
  );
  const heldNow = await sessions.isClaudeOpenInVsCode(claudeSession);
  const last = added.at(-1);
  if (!last) {
    if (!!chat.vsCodeHeld !== heldNow) {
      if (heldNow) chat.vsCodeHeld = true;
      else delete chat.vsCodeHeld;
      await core.storage.save(chat);
    }
    return 0;
  }
  chat.messages.push(...added);
  sessionFor(chat, "claude").through = last.id;
  if (heldNow) chat.vsCodeHeld = true;
  else delete chat.vsCodeHeld;
  chat.updated = Math.max(chat.updated, last.ended ?? last.created);
  await core.storage.save(chat);
  // Drop any idle Relay Claude process so the next send resumes fresh from disk.
  await core.sessions.letGo(id, "claude").catch(() => {});
  for (const message of added)
    core.emit({ chatId: id, message: structuredClone(message) });
  return added.length;
}

/**
 * Catch-up for a caller that already holds the thread's control lock.
 * Skips threads that are answering, away on another computer, or not shared
 * with VS Code.
 */
export async function catchUpFromVsCodeHeld(
  core: ChatCore,
  sessions: TerminalSessions,
  id: string,
) {
  if (core.active.has(id) || core.active.hasSide(id)) return 0;
  const chat = await core.storage.load(id);
  if (chat.sentTo || !sharedWithVsCode(chat)) return 0;
  const provider = vsCodeTargetProvider(chat);
  if (provider === "claude") {
    const claudeSession = chat.sessions?.claude?.thread;
    if (claudeSession)
      return catchUpClaude(core, sessions, chat, id, claudeSession);
  }
  const codexThread = chat.sessions?.codex?.thread;
  if (!codexThread) return 0;
  const turns = await sessions.codexThreadTurns(codexThread);
  const outside = newTurns(turns, chat);
  const added: ChatMessage[] = outside.flatMap((turn) =>
    turn.messages.map((m) => ({
      ...m,
      agentTurn: turn.id,
      writtenIn: "vscode" as const,
    })),
  );
  const last = added.at(-1);
  if (!last) {
    // If Codex's writer lock has already cleared (e.g. VS Code was reloaded or
    // closed), drop the lock reminder automatically without waiting for a send.
    if (chat.vsCodeHeld) {
      const state = await codexLockState(
        await sessions.codexHomes(),
        codexThread,
      );
      if (state === "clear") {
        delete chat.vsCodeHeld;
        await core.storage.save(chat);
      }
    }
    return 0;
  }
  chat.messages.push(...added);
  // Codex wrote these itself, so it has heard them; other agents haven't.
  sessionFor(chat, "codex").through = last.id;
  // VS Code just wrote to the thread; mark held unless its lock already cleared.
  const lockState = await codexLockState(
    await sessions.codexHomes(),
    codexThread,
  );
  if (lockState === "clear") delete chat.vsCodeHeld;
  else chat.vsCodeHeld = true;
  chat.updated = Math.max(chat.updated, last.ended ?? last.created);
  await core.storage.save(chat);
  for (const message of added)
    core.emit({ chatId: id, message: structuredClone(message) });
  return added.length;
}

/**
 * Brings into a thread shared with VS Code the turns written in VS Code since
 * sharing began, so the thread shows what its agent already knows. Nothing
 * while Relay is answering. Answers how many messages came in.
 */
export function catchUpFromVsCode(
  core: ChatCore,
  sessions: TerminalSessions,
  id: string,
) {
  return core.control(id, () => catchUpFromVsCodeHeld(core, sessions, id));
}
