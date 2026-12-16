import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type {
  ChatScope,
  ChatSummary,
  ChatWorkspace,
  Project,
} from "../../shared/projects";
import { api } from "../lib/api";
import { SCRATCH_CHATS } from "../lib/chat-events";
import {
  currentNewThread,
  freshNewThread,
  loadDraftScope,
  resetDraftScope,
  reviewDraftIn,
  saveDraftScope,
  setCurrentNewThread,
} from "../features/composer/drafts";
import type { NavigationLock } from "../lib/navigation-lock";
import { openThread } from "../lib/thread-storage";
import type { ThreadView } from "../features/thread/useThreadView";
import { useWorkspacePanes } from "../lib/workspace-panes";
import type { ThreadWindow } from "../../shared/thread-windows";
import { projectChatsQuery } from "../lib/workspace-queries";
import { readText, writeText } from "../lib/persisted-store";

/** What the main pane shows: a project, the Pull requests page or Usage. */
export type Surface = "project" | "inbox" | "usage" | "schedules";

export type ShellNavigation = ReturnType<typeof useShellNavigation>;

/**
 * Where the shell is: a project and its open thread, or the project's unsent
 * one while none is, or the Pull requests page. A thread brings back the
 * panes it had open, and each project the thread it showed last.
 *
 * A thread's own window is `pinned` to it: it never leaves that thread nor
 * saves where it is, and anywhere else it's asked to go opens in the main
 * window.
 */
export function useShellNavigation(
  projects: Project[] | undefined,
  lock: NavigationLock,
  view: ThreadView,
  pinned?: ThreadWindow,
) {
  const [selected, setSelected] = useState(
      () => pinned?.projectId ?? readText("relay-project-id"),
    ),
    [chatId, setOpenChat] = useState<string | null>(pinned?.chatId ?? null);
  /** Somewhere a pinned window doesn't go: the main window shows it instead. */
  const elsewhere = (projectId: string, id?: string | null) => {
    if (id === pinned?.chatId) return;
    void api.openInMainWindow(projectId, id ?? undefined).catch(() => {});
  };
  const setChatId = (id: string | null) => {
    if (pinned) elsewhere(pinned.projectId, id);
    else setOpenChat(id);
  };
  const [draftScope, setDraftScope] = useState<ChatScope>({
    kind: "project",
  });
  /** Where the unsent thread will work, as its picker changes. */
  const [draftWorkspace, setDraftWorkspace] =
    useState<ChatWorkspace>("checkout");
  /** A page shown instead of a project: Pull requests, Usage or Schedules. */
  const [surface, setSurface] = useState<Surface>(() => savedSurface(pinned));
  const inbox = surface === "inbox";
  const setInbox = (on: boolean) => setSurface(on ? "inbox" : "project");
  const project = pinned
    ? projects?.find((p) => p.id === pinned.projectId)
    : (projects?.find((p) => p.id === selected) ??
      projects?.find((p) => !p.scratch) ??
      projects?.[0]);
  // Which of the project's unsent threads shows while no thread is open.
  const draftId = project ? currentNewThread(project.id) : "";
  const chats = useProjectChats(project);
  const chat = chats.data?.find((c) => c.id === chatId);
  // A PR thread reviews its PR; any other thread shows the working tree.
  const scope = chat?.scope ?? draftScope;
  const pull = scope.kind === "pr" ? scope.ref : null;
  const panes = useWorkspacePanes(chatId ?? draftId, !!pull);
  const restoredProject = useSavedNavigation({
    pinned,
    projectId: project?.id,
    chatId,
    draftId,
    draftScope,
    surface,
    panes,
    setChatId,
    setDraftScope,
  });

  /**
   * Opens `next`, or with `fresh` one of the project's unsent threads: a new
   * one on the repository, or with a draft's id that draft, in the scope it
   * was written for.
   */
  function navigate(
    p: Project,
    next?: ChatSummary,
    fresh: boolean | string = false,
  ) {
    if (lock.blocked()) return false;
    if (pinned) {
      elsewhere(p.id, fresh ? null : next?.id);
      return false;
    }
    if (fresh || next) openThread.save(p.id, next?.id ?? null);
    if (fresh) {
      const id = fresh === true ? freshNewThread(p.id) : fresh;
      // Switching projects restores the saved scope, so a fresh thread drops it.
      if (fresh === true) resetDraftScope(id);
      setCurrentNewThread(p.id, id);
      setDraftScope(loadDraftScope(id));
      if (!next) panes.switchTo(id, fresh === true);
    }
    setSelected(p.id);
    if (next || fresh) setChatId(next?.id ?? null);
    if (next) panes.switchTo(next.id);
    setInbox(false);
    view.clear();
    return true;
  }

  /** Opens a thread with the panes it had open when it was last on screen. */
  function openChat(id: string) {
    if (pinned) return elsewhere(pinned.projectId, id);
    // The turn and file the last thread showed don't carry over to another.
    if (id !== chatId) view.clear();
    setChatId(id);
    panes.switchTo(id);
  }

  /** A thread keeps the scope it started with; another one takes a new thread. */
  function newThreadIn(next: ChatScope) {
    if (lock.blocked() || pinned) return;
    // A deep review already set up opens again rather than starting over.
    const review =
      next.kind === "review" && project ? reviewDraftIn(project.id) : undefined;
    if (review && project) {
      setCurrentNewThread(project.id, review);
      panes.switchTo(review);
    } else if (chat && project) {
      // From a thread it starts afresh, not in a draft written for something else.
      const id = freshNewThread(project.id);
      setCurrentNewThread(project.id, id);
      panes.switchTo(id, true);
    } else if (panes.layout.open.changes) {
      panes.setOpen("changes", false);
    }
    setChatId(null);
    setDraftScope(next);
  }

  /** Returns the current draft's scope to the repository after it becomes a thread. */
  const resetDraft = () => setDraftScope({ kind: "project" });

  return {
    /**
     * Whether it has come back to where it was last time. Until then a page
     * opened over it, as Settings, closes again as the thread comes back.
     */
    restored:
      !!pinned || (!!projects && (!project || project.id === restoredProject)),
    /** The project last chosen, which `project` falls back from while it's gone. */
    selected,
    setSelected,
    project,
    chats,
    chatId,
    setChatId,
    chat,
    draftId,
    draftScope,
    draftWorkspace,
    setDraftWorkspace,
    scope,
    pull,
    surface,
    setSurface,
    /** The Pull requests page shows. */
    inbox,
    /** Shows the Pull requests page, or with false the project. */
    setInbox,
    panes,
    navigate,
    openChat,
    newThreadIn,
    resetDraft,
  };
}

/** Restores each project's open thread and saves navigation choices as they change. */
function useSavedNavigation({
  pinned,
  projectId,
  chatId,
  draftId,
  draftScope,
  surface,
  panes,
  setChatId,
  setDraftScope,
}: {
  pinned?: ThreadWindow;
  projectId?: string;
  chatId: string | null;
  draftId: string;
  draftScope: ChatScope;
  surface: Surface;
  panes: ReturnType<typeof useWorkspacePanes>;
  setChatId: (id: string | null) => void;
  setDraftScope: (scope: ChatScope) => void;
}) {
  const [restoredProject, setRestoredProject] = useState<string>();

  useEffect(() => {
    if (pinned) panes.switchTo(pinned.chatId);
    else if (projectId) {
      writeText("relay-project-id", projectId);
      const saved = openThread.load(projectId);
      setChatId(saved || null);
      setDraftScope(loadDraftScope(currentNewThread(projectId)));
      panes.switchTo(saved || currentNewThread(projectId));
      setRestoredProject(projectId);
    }
  }, [projectId]);

  useEffect(() => {
    if (projectId && projectId === restoredProject)
      saveDraftScope(draftId, draftScope);
  }, [draftScope, draftId, restoredProject]);

  useEffect(() => {
    if (!pinned) writeText("relay-surface", surface);
  }, [surface]);

  useEffect(() => {
    if (projectId && projectId === restoredProject)
      openThread.save(projectId, chatId);
  }, [projectId, chatId, restoredProject]);

  return restoredProject;
}

function savedSurface(pinned?: ThreadWindow): Surface {
  if (pinned) return "project";
  const saved = readText("relay-surface");
  return saved === "inbox" || saved === "usage" || saved === "schedules"
    ? saved
    : "project";
}

/** The open project's threads, using Scratchpad's cached list while a Scratchpad project loads. */
function useProjectChats(project: Project | undefined) {
  const qc = useQueryClient();
  return useQuery({
    ...projectChatsQuery(project?.id ?? ""),
    enabled: !!project,
    // Every Scratchpad chat is its own project, so opening one switches
    // projects; until its list loads, the sidebar's Scratchpad list already
    // has it, and without it the thread reads as a new chat for a moment.
    // An empty stand-in would read as loaded, and a thread window takes a
    // loaded list without its thread as the thread being gone.
    placeholderData: () => {
      if (!project?.scratch) return undefined;
      const own = qc
        .getQueryData<ChatSummary[]>(SCRATCH_CHATS)
        ?.filter((c) => c.projectId === project.id);
      return own?.length ? own : undefined;
    },
  });
}
