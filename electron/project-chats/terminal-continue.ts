import { randomUUID } from "node:crypto";
import { branchNameProblem } from "../../shared/branch-names";
import type {
  ChatWorkspace,
  ContinuedSession,
  ProjectChat,
  LinkedFolder,
} from "../../shared/projects";
import {
  continuesAsCopy,
  sessionOrigin,
  vsCodeChat,
  type TerminalSession,
  type TerminalSessionPick,
} from "../../shared/terminal-sessions";
import { accountHomes, accountLabel } from "../agents/accounts";
import type { TerminalSessions } from "../terminal-sessions";
import type { ChatCore } from "./core";
import { chatSummary } from "./chat-summaries";
import type { ThreadWorktrees } from "./worktrees";
import { catchUpFromVsCode, catchUpFromVsCodeHeld } from "./vscode-catch-up";

const TITLE_LIMIT = 120;

/** A session's title as a thread title: one line, no control characters. */
export function threadTitle(title: string) {
  const line = title
    .replace(/[\u0000-\u001f\u007f-\u009f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return line.slice(0, TITLE_LIMIT) || "Terminal session";
}

/**
 * Threads that carry on a Claude Code or Codex session the user ran in a
 * terminal, the agent's app or its VS Code extension: resumed when nothing
 * holds it, otherwise continued in a copy.
 */
export class TerminalContinue {
  /** Sessions being brought over; a second pick waits for the first's thread. */
  private continuing = new Map<string, Promise<ContinuedSession>>();

  constructor(
    private core: ChatCore,
    private worktrees: ThreadWorktrees,
    private sessions: TerminalSessions,
  ) {
    this.core.catchUpVsCode = (id) => this.catchUpFromVsCodeHeld(id);
  }

  async list(projectId: string): Promise<TerminalSession[]> {
    const root = await this.core.projects.root(projectId);
    const found = await this.sessions.list(root);
    const ownSessions = await this.threadCodexSessions(projectId, found);
    const counts = new Map<string, number>();
    for (const { provider } of accountHomes())
      counts.set(provider, (counts.get(provider) ?? 0) + 1);
    const others = found.filter(
      (session) =>
        !(session.provider === "codex" && ownSessions.has(session.id)),
    );
    return others.map(({ path, storage, ...session }) => {
      const thread = this.continuedBy(projectId, session);
      const copies = !!thread && thread.fromTerminal?.how !== "resumed";
      return {
        ...session,
        ...(thread ? { chatId: thread.id } : {}),
        ...(copies ? { chatCopies: true as const } : {}),
        ...((counts.get(session.provider) ?? 0) > 1
          ? { accountLabel: accountLabel(session.provider, session.account) }
          : {}),
      };
    });
  }

  /**
   * A thread holding the session's conversation so far, with its agent set
   * to carry on in it; the thread that already does, archived or not, if
   * there is one. `created` says which.
   */
  async continue(
    projectId: string,
    pick: TerminalSessionPick,
    workspace: ChatWorkspace = "checkout",
    branch?: string,
    links?: LinkedFolder[],
    sourceRoot?: string,
  ): Promise<ContinuedSession> {
    const wantsOriginal =
      sourceRoot === undefined &&
      !!pick.original &&
      (pick.provider === "codex" || pick.provider === "claude");
    const key = `${projectId}:${pick.provider}:${pick.session}:${wantsOriginal}`;
    const making = this.continuing.get(key);
    if (making) return { chat: (await making).chat, created: false };
    const session = { provider: pick.provider, id: pick.session };
    // A thread working in a copy doesn't carry on the chat itself.
    const already = wantsOriginal
      ? this.continuesItself(projectId, session)
      : this.continuedBy(projectId, session);
    if (already) return { chat: already, created: false };
    const made = this.make(
      projectId,
      pick,
      workspace,
      branch,
      links,
      sourceRoot,
    );
    this.continuing.set(key, made);
    try {
      return await made;
    } finally {
      this.continuing.delete(key);
    }
  }

  private async worktreeBranch(
    projectId: string,
    workspace: ChatWorkspace,
    branch?: string,
  ) {
    const { plain } = await this.core.projects.inspect(projectId);
    if (plain && workspace === "worktree")
      throw new Error("Worktrees need a Git repository.");
    const named = workspace === "worktree" ? branch : undefined;
    const problem = named && branchNameProblem(named);
    if (problem) throw new Error(problem);
    return named;
  }

  private async attachWorktree(
    chat: ProjectChat,
    root: string,
    branch: string | undefined,
    provider: TerminalSession["provider"],
  ) {
    const { worktree } = await this.worktrees.copyFor(
      chat,
      root,
      chat.title,
      branch,
    );
    chat.worktree = worktree;
    // The session ran in the project folder; its paths point there.
    chat.movedIn = {
      from: root,
      to: worktree.path!,
      owed: [`${provider}:main`],
      copied: true,
    };
  }

  private async make(
    projectId: string,
    pick: TerminalSessionPick,
    workspace: ChatWorkspace,
    branch?: string,
    links?: LinkedFolder[],
    sourceRoot?: string,
  ): Promise<ContinuedSession> {
    const named = await this.worktreeBranch(projectId, workspace, branch);
    const root = await this.core.projects.root(projectId);
    const session = await this.sessions.find(sourceRoot ?? root, pick);
    if (!session)
      throw new Error("That session is no longer in this project's folder.");
    const importing = sourceRoot !== undefined;
    const original = !importing && !!pick.original && vsCodeChat(session);
    if (original && workspace === "worktree")
      throw new Error(
        "Continuing the original VS Code chat needs Current checkout so both apps stay in the same folder.",
      );
    // Only a VS Code chat can open beside an existing copy; anything else reuses it.
    if (!original) {
      const existing = this.continuedBy(projectId, session);
      if (existing) return { chat: existing, created: false };
    }
    const { messages, cut: lastCut } = await this.sessions.history(session);
    // An import belongs to Relay, including an unfinished tail. Native forks
    // can retain a dependency on source rollouts that the other app removes.
    const cut = importing ? undefined : lastCut;
    // In a copy, the thread's history ends where the copy is cut, after an
    // answer whose turn finished. Without one, the conversation goes to the
    // agent as text instead.
    const copy = importing || (!original && continuesAsCopy(session));
    const kept =
      copy && cut
        ? messages.slice(0, messages.findIndex((m) => m.id === cut.message) + 1)
        : messages;
    const last = kept.at(-1);
    if (!last) throw new Error("That session has no conversation to continue.");
    const chat = this.buildChat(projectId, root, session, kept, last, {
      importing,
      copy,
      cut,
      links,
      sourceRoot,
    });
    if (workspace === "worktree")
      await this.attachWorktree(chat, root, named, session.provider);
    // Stored only once whole, so no one sees it half made.
    await this.core.storage.add(chat);
    return { chat: chatSummary(chat), created: true };
  }

  private buildChat(
    projectId: string,
    root: string,
    session: Omit<TerminalSession, "turns">,
    kept: ProjectChat["messages"],
    last: ProjectChat["messages"][number],
    {
      importing,
      copy,
      cut,
      links,
      sourceRoot,
    }: {
      importing: boolean;
      copy: boolean;
      cut?: { message: string; point: { thread: string; at: string } };
      links?: LinkedFolder[];
      sourceRoot?: string;
    },
  ): ProjectChat {
    const now = Date.now();
    const updated = importing
      ? Math.max(session.updated, last.created, last.ended ?? 0)
      : now;
    const chat: ProjectChat = {
      id: randomUUID(),
      projectId,
      scope: { kind: "project" },
      title: threadTitle(session.title),
      created: importing ? kept[0]!.created : now,
      updated,
      seenAt: updated,
      ...(importing ? { settledAt: updated } : {}),
      messages: kept,
      ...(sourceRoot && sourceRoot !== root
        ? {
            movedIn: {
              from: sourceRoot,
              to: root,
              owed: [`${session.provider}:main`],
              selected: true as const,
            },
          }
        : {}),
      ...(links?.length ? { links } : {}),
      accounts: { [session.provider]: session.account },
      fromTerminal: {
        provider: session.provider,
        session: session.id,
        how: !copy ? "resumed" : cut ? "forked" : "text",
        open: session.live,
        ...sessionOrigin(session),
        through: last.id,
      },
    };
    if (!copy) {
      chat.sessions = {
        [session.provider]: { thread: session.id, through: last.id },
      };
      // Codex can't report whether VS Code still holds it; Claude's session
      // list tells us live whether a VS Code tab is open right now.
      if (vsCodeChat(session) && (session.provider === "codex" || session.live))
        chat.vsCodeHeld = true;
    } else if (cut) {
      last.forkPoint = cut.point;
      chat.forkedAt = last.id;
    }
    return chat;
  }

  /** The thread continuing the session; an archived one too, which may come back. */
  /**
   * The Codex sessions the project's threads work in. A thread that carries
   * on a VS Code chat works in a fork that Codex marks as VS Code's too, so
   * without this the list would offer the thread's own session back to it.
   */
  private async threadCodexSessions(
    projectId: string,
    found: TerminalSession[],
  ) {
    const ids = new Set<string>();
    const vscodeCodex = found.some((s) => s.provider === "codex" && s.vscode);
    if (!vscodeCodex) return ids;
    const codexThreads = (this.core.store.get().chats ?? []).filter(
      (c) => c.projectId === projectId && c.providers?.includes("codex"),
    );
    for (const summary of codexThreads) {
      const chat = await this.core.storage
        .load(summary.id)
        .catch(() => undefined);
      const replies = Object.values(chat?.replySessions ?? {});
      for (const sessions of [chat?.sessions, ...replies]) {
        const id = sessions?.codex?.thread;
        // A thread carrying on the chat itself still lists it, as in Relay.
        const continuedChat = id === chat?.fromTerminal?.session;
        if (id && !continuedChat) ids.add(id);
      }
    }
    return ids;
  }

  /** See catchUpFromVsCode. */
  catchUpFromVsCode(id: string) {
    return catchUpFromVsCode(this.core, this.sessions, id);
  }

  /** See catchUpFromVsCodeHeld. */
  catchUpFromVsCodeHeld(id: string) {
    return catchUpFromVsCodeHeld(this.core, this.sessions, id);
  }

  /** Configured Codex home folders for lock-file checks. */
  codexHomes() {
    return this.sessions.codexHomes();
  }

  /** Whether VS Code's Claude Code extension currently has a live tab on `id`. */
  isClaudeOpenInVsCode(id: string) {
    return this.sessions.isClaudeOpenInVsCode(id);
  }

  /** Makes a Relay-started Claude session visible to VS Code before opening it there. */
  exposeClaudeToVsCode(root: string, id: string, title?: string) {
    return this.sessions.exposeClaudeToVsCode(root, id, title);
  }

  /** The threads carrying on the session, archived or not. */
  private threadsOf(
    projectId: string,
    session: { provider: string; id: string },
  ) {
    return (this.core.store.get().chats ?? []).filter(
      (c) =>
        c.projectId === projectId &&
        c.fromTerminal?.provider === session.provider &&
        c.fromTerminal.session === session.id,
    );
  }

  /** The thread carrying on the session itself, rather than a copy of it. */
  private continuesItself(
    projectId: string,
    session: { provider: string; id: string },
  ) {
    return this.threadsOf(projectId, session).find(
      (c) => c.fromTerminal?.how === "resumed",
    );
  }

  /** The thread a pick of the session opens: the one carrying on the session itself, else any. */
  private continuedBy(
    projectId: string,
    session: { provider: string; id: string },
  ) {
    return (
      this.continuesItself(projectId, session) ??
      this.threadsOf(projectId, session)[0]
    );
  }
}
