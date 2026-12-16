import { useRef, useState } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import {
  lastComposerSettings,
  threadsSharing,
  type ChatSummary,
  type ChatTriage,
  type ChatTriageState,
  type Project,
  type WorktreeStatus,
} from "../../../shared/projects";
import { triageState } from "../../../shared/chat-activity";
import { nextAfterSettle, triaged } from "./activity";
import { api } from "../../lib/api";
import { undos } from "../../lib/undo";
import { errorMessage } from "../../../shared/error-message";
import { forkThreadSettings } from "../agents/composer-settings";
import { fetchChat } from "../../lib/chat-events";
import { useThreadDelete } from "./DeleteThreadDialog";
import { useSnoozeDialogs } from "./useSnoozeDialogs";
import type { StartedFamilies } from "../../../shared/started-families";

export type ThreadMenuAction =
  | { kind: "new" }
  | { kind: "fork" }
  | { kind: "settle" }
  | { kind: "rename" }
  | { kind: "regenerate" }
  | { kind: "reload" }
  | { kind: "detach" }
  | { kind: "move-worktree" }
  | { kind: "snooze-pick" }
  | { kind: "project-settings" }
  | { kind: "own-window"; open: boolean }
  | { kind: "delete" }
  | { kind: "triage"; triage: ChatTriage };

export type ThreadActions = ReturnType<typeof useThreadActions>;

/** Settling, archiving and snoozing are what ⌘Z can take back. */
const UNDOABLE = new Set<ChatTriage["kind"]>([
  "settle",
  "settle-when-done",
  "archive",
  "snooze",
]);

/**
 * How many files the thread's worktree has that the checkout lacks: what
 * archiving would leave behind. None when others work in it, as it stays
 * theirs, or when it's all landed, as it goes by itself then.
 */
async function worktreeWork(qc: QueryClient, c: ChatSummary) {
  const w = c.worktree;
  // A folder Relay didn't make is never deleted, so there's nothing to ask.
  if (!w?.path || w.removedAt || w.cleanedUp || w.adopted) return 0;
  const listed = qc
    .getQueriesData<ChatSummary[]>({ queryKey: ["project-chats"] })
    .flatMap(([, list]) => list ?? []);
  if (threadsSharing(listed, c).length) return 0;
  // Git is asked only when the thread's Changes hasn't, and not for long:
  // without an answer the thread archives and its worktree stays.
  const status =
    qc.getQueryData<WorktreeStatus>(["worktree", c.id]) ??
    (await Promise.race([
      api.projectWorktree(c.id).catch(() => null),
      new Promise<null>((resolve) => setTimeout(resolve, 1000, null)),
    ]));
  return status && !status.removed ? status.files.length : 0;
}

/** Forks `c` from its latest answer, the fork's composer set as that answer's was. */
async function forkThread(qc: QueryClient, c: ChatSummary) {
  const forked = await api.forkProjectChat(c.id);
  const history = await fetchChat(qc, forked.id);
  forkThreadSettings(
    c.id,
    forked.id,
    forked.provider,
    lastComposerSettings(history),
  );
  return forked;
}

/**
 * What the sidebar does to a thread: opening, triage, naming, forking it and
 * reloading its agent. Each change shows at once in every list holding the
 * thread; a failure goes to `setError`.
 */
export function useThreadActions({
  chatId,
  families,
  projects,
  scratch,
  open,
  onNew,
  onProjectSettings,
  setError,
}: {
  /** The open thread. */
  chatId: string | undefined;
  /** Activity's cards in order, started threads left under their lead. */
  families: Pick<StartedFamilies<ChatSummary>, "top" | "headers">;
  projects: Map<string, Project>;
  /** Scratchpad's projects, whose threads share one list. */
  scratch: Set<string>;
  open: (c: ChatSummary) => void;
  /** Opens a new thread in `p`. */
  onNew: (p: Project) => void;
  onProjectSettings: (projectId: string) => void;
  setError: (message: string | undefined) => void;
}) {
  const qc = useQueryClient();
  const [renaming, setRenaming] = useState<string>();
  /** The thread the Move into its own worktree dialog is for. */
  const [moving, setMoving] = useState<string>();
  /** The thread whose archive asks about its worktree, with the files only it has. */
  const [archiving, setArchiving] = useState<{
    chat: ChatSummary;
    files: number;
  }>();
  /** Threads whose title is being generated again. */
  const [regenerating, setRegenerating] = useState<ReadonlySet<string>>(
    new Set(),
  );
  const failed = (e: unknown) => setError(errorMessage(e));
  /** Every list holding it: its project's, and Scratchpad's for a scratch chat. */
  const patch = (c: ChatSummary, change: (c: ChatSummary) => ChatSummary) =>
    qc.setQueriesData<ChatSummary[]>({ queryKey: ["project-chats"] }, (list) =>
      list?.map((entry) => (entry.id === c.id ? change(entry) : entry)),
    );
  const refresh = (c: ChatSummary) =>
    qc.invalidateQueries({
      queryKey: scratch.has(c.projectId)
        ? ["project-chats"]
        : ["project-chats", c.projectId],
    });
  /** Where the shell is by the time an undo runs. */
  const latest = useRef({ chatId, open });
  latest.current = { chatId, open };
  /**
   * Puts back the marks a thread had `before` the action that is `done`,
   * then `back` to it if the action had moved away.
   */
  const restore = async (
    c: ChatSummary,
    before: ChatTriageState,
    done: Promise<ChatSummary>,
    back?: () => void,
  ) => {
    const action: ChatTriage = {
      kind: "restore",
      from: triageState(await done),
      to: before,
    };
    patch(c, (entry) => triaged(entry, action, Date.now()));
    try {
      await api.triageProjectChat(c.id, action);
    } finally {
      refresh(c);
    }
    back?.();
  };
  const apply = async (
    c: ChatSummary,
    action: ChatTriage,
    back?: () => void,
  ) => {
    setError(undefined);
    // Mark unread, auto-settle and pin leave its Activity section alone, and with it any undo.
    const keepsSection = ["unread", "auto-settle", "pin"].includes(action.kind);
    const token = keepsSection ? undefined : undos.claim([c.id]);
    const before = triageState(c);
    patch(c, (entry) => triaged(entry, action, Date.now()));
    const done = api.triageProjectChat(c.id, action);
    if (token !== undefined && UNDOABLE.has(action.kind))
      undos.offer(token, [c.id], () => restore(c, before, done, back));
    try {
      await done;
    } catch (e) {
      if (token !== undefined) undos.drop(token);
      failed(e);
    } finally {
      refresh(c);
    }
  };
  const snoozing = useSnoozeDialogs(apply);
  const triage = async (c: ChatSummary, action: ChatTriage) => {
    if (snoozing.asksWhere(c, action)) return;
    if (action.kind === "archive" && !action.dropWorktree) {
      const files = await worktreeWork(qc, c);
      if (files) return setArchiving({ chat: c, files });
    }
    return apply(c, action);
  };
  /**
   * Settling the open thread moves on to its neighbour in activity, or a new
   * thread; undoing it comes back unless you went elsewhere meanwhile. A
   * running thread settles when done: it stays settled once its answer ends.
   */
  const settle = (c: ChatSummary) => {
    const back = c.id === chatId ? moveOn(c) : undefined;
    void apply(c, { kind: c.running ? "settle-when-done" : "settle" }, back);
  };
  /**
   * Opens the thread after `c` in activity, or a new thread; what it returns
   * comes back to `c` unless you went elsewhere meanwhile.
   */
  const moveOn = (c: ChatSummary) => {
    const next = nextAfterSettle(families, c);
    const p = projects.get(c.projectId);
    if (next) open(next);
    else if (p) onNew(p);
    if (!next && !p) return undefined;
    return () => {
      if (latest.current.chatId === next?.id) latest.current.open(c);
    };
  };
  const deletion = useThreadDelete({
    openId: () => latest.current.chatId,
    moveOn,
    setError,
    refresh,
  });
  const rename = async (c: ChatSummary, title: string) => {
    patch(c, (entry) => ({ ...entry, title, renamed: true }));
    try {
      await api.renameProjectChat(c.id, title);
    } catch (e) {
      failed(e);
    } finally {
      void refresh(c);
    }
  };
  const regenerate = async (c: ChatSummary) => {
    setRegenerating((ids) => new Set(ids).add(c.id));
    setError(undefined);
    try {
      const named = await api.regenerateProjectChatTitle(c.id);
      patch(c, (entry) => ({
        ...entry,
        title: named.title,
        renamed: undefined,
      }));
    } catch (e) {
      failed(e);
    } finally {
      setRegenerating((ids) => {
        const next = new Set(ids);
        next.delete(c.id);
        return next;
      });
      void refresh(c);
    }
  };
  /** Threads whose agent is restarting on its conversation. */
  const [reloading, setReloading] = useState<ReadonlySet<string>>(new Set());
  const reload = async (c: ChatSummary) => {
    setReloading((ids) => new Set(ids).add(c.id));
    setError(undefined);
    try {
      await api.reloadProjectChatSession(c.id);
      void qc.invalidateQueries({ queryKey: ["provider-commands"] });
    } catch (e) {
      failed(e);
    } finally {
      setReloading((ids) => {
        const next = new Set(ids);
        next.delete(c.id);
        return next;
      });
    }
  };
  /** Takes a started thread out from under its lead, for good. */
  const detach = async (c: ChatSummary) => {
    setError(undefined);
    patch(c, (entry) => ({ ...entry, startedBy: undefined }));
    try {
      await api.detachProjectChat(c.id);
    } catch (e) {
      failed(e);
    } finally {
      void refresh(c);
    }
  };
  /** Forks from the latest answer and opens the fork, unless the user opened another thread meanwhile. */
  const fork = async (c: ChatSummary) => {
    setError(undefined);
    const from = latest.current.chatId;
    try {
      const forked = await forkThread(qc, c);
      await refresh(c);
      if (latest.current.chatId === from) open(forked);
    } catch (e) {
      failed(e);
    }
  };
  return {
    open,
    triage,
    settle,
    /** The thread whose name is being typed. */
    renaming,
    setRenaming,
    rename,
    moving,
    setMoving,
    snoozing,
    archiving,
    /** Archives the thread the question was for, its worktree's folder going too or not. */
    archive(dropWorktree: boolean) {
      if (!archiving) return;
      setArchiving(undefined);
      void apply(archiving.chat, {
        kind: "archive",
        ...(dropWorktree ? { dropWorktree: true as const } : {}),
      });
    },
    cancelArchive: () => setArchiving(undefined),
    deletion,
    regenerating,
    reloading,
    /** Does what the thread's right-click menu picked. */
    act(c: ChatSummary, action: ThreadMenuAction) {
      const p = projects.get(c.projectId);
      switch (action.kind) {
        case "new":
          if (p) onNew(p);
          return;
        case "fork":
          return void fork(c);
        case "settle":
          return settle(c);
        case "rename":
          return setRenaming(c.id);
        case "regenerate":
          return void regenerate(c);
        case "reload":
          return void reload(c);
        case "detach":
          return void detach(c);
        case "move-worktree":
          return setMoving(c.id);
        case "snooze-pick":
          return snoozing.setPicking(c);
        case "project-settings":
          return onProjectSettings(c.projectId);
        case "own-window":
          return void (
            action.open
              ? api.openThreadWindow(c.projectId, c.id)
              : api.returnThreadWindow(c.id)
          ).catch(failed);
        case "delete":
          return deletion.ask(c);
        case "triage":
          return void triage(c, action.triage);
      }
    },
  };
}
