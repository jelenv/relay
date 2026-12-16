import { homedir } from "node:os";
import type { ProjectChat } from "../../shared/projects";
import { runAccount } from "../agents/accounts";
import { withAppServer } from "../agents/provider-commands";

/** Serializes best-effort Codex archive calls per thread without holding its turn lock. */
const pending = new Map<string, Promise<void>>();

/** Runs `work` after any earlier Codex archive sync for `chatId`, never failing the caller. */
export function queueCodexArchive(chatId: string, work: () => Promise<void>) {
  const previous = pending.get(chatId) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(work);
  const tracked = next.finally(() => {
    if (pending.get(chatId) === tracked) pending.delete(chatId);
  });
  pending.set(chatId, tracked);
  return next;
}

/**
 * The Codex conversation Relay started for the thread, which VS Code and the
 * Codex app list too. Not a VS Code chat the thread carries on itself: that
 * one is the user's, there as much as here.
 */
export function relaysCodexThread(chat: ProjectChat) {
  const thread = chat.sessions?.codex?.thread;
  if (!thread || thread === chat.fromTerminal?.session) return undefined;
  return thread;
}

/**
 * Best-effort sync to Codex on the account the thread runs. Never blocks or
 * fails Relay's own archive/restore: if VS Code holds the lock, it logs and
 * leaves Codex as it is.
 */
async function askCodex(chat: ProjectChat, method: string, task: string) {
  const threadId = relaysCodexThread(chat);
  if (!threadId) return;
  try {
    const { env } = await runAccount("codex", chat.accounts?.codex);
    await withAppServer(
      homedir(),
      task,
      (wire) => wire.request(method, { threadId }),
      { env },
    );
  } catch (error) {
    console.warn(`Codex couldn't run ${method}:`, error);
  }
}

/**
 * Archives the thread's Codex conversation along with it, or brings it back,
 * so VS Code and the Codex app list what Relay does. A run brings an archived
 * one back, and its end archives it again.
 */
export const archiveCodexThread = (chat: ProjectChat, archived: boolean) =>
  archived
    ? askCodex(chat, "thread/archive", "archiving its conversation")
    : askCodex(chat, "thread/unarchive", "bringing back its conversation");
