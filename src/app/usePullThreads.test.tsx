// @vitest-environment happy-dom
import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { flush, mount, update } from "../../tests/unit/hook-harness";
import { api } from "../lib/api";
import { usePullThreads } from "./usePullThreads";
import { useShellNavigation } from "./useShellNavigation";
import {
  loadDraftScope,
  readDraft,
  writeDraft,
} from "../features/composer/drafts";
import { threadDraftKey } from "../lib/thread-storage";
import type { ChatSummary, Project } from "../../shared/projects";
import type { NavigationLock } from "../lib/navigation-lock";
import type { ThreadView } from "../features/thread/useThreadView";

vi.mock("../lib/api", () => ({
  api: {
    createProjectChat: vi.fn(),
    projectChats: vi.fn(async () => []),
  },
}));

afterEach(() => vi.clearAllMocks());

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((ok) => (resolve = ok));
  return { promise, resolve };
}

const ref = { owner: "o", name: "r", number: 7 };
const thread = { id: "pr-thread", projectId: "a" } as ChatSummary;
const lock = { locked: false, blocked: () => false } as unknown as NavigationLock;

type Nav = Parameters<typeof usePullThreads>[0];

function setup(reviewOpen = false) {
  const openChat = vi.fn(),
    setChatId = vi.fn(),
    show = vi.fn(),
    navigate = vi.fn();
  const navIn = (projectId: string, pull: typeof ref | null = null): Nav =>
    ({
      project: { id: projectId } as Project,
      chats: { data: [], refetch: vi.fn(async () => ({})) },
      chat: undefined,
      chatId: null,
      draftId: `new:${projectId}`,
      surface: "project",
      pull,
      panes: { show, layout: { open: { changes: reviewOpen } } },
      navigate,
      openChat,
      setChatId,
      resetDraft: vi.fn(),
    }) as unknown as Nav;
  let nav = navIn("a", reviewOpen ? ref : null);
  const client = new QueryClient();
  const result = mount(
    () => usePullThreads(nav, lock, vi.fn()),
    (child) => createElement(QueryClientProvider, { client }, child),
  );
  const moveTo = (projectId: string) => {
    nav = navIn(projectId);
    result.rerender();
  };
  return { result, moveTo, openChat, setChatId, show, navigate };
}

it("doesn't open a PR thread made in a project the user has left", async () => {
  const made = deferred<ChatSummary>();
  vi.mocked(api.createProjectChat).mockReturnValue(made.promise);
  const s = setup();

  const opening = s.result().review(ref);
  s.moveTo("b");
  made.resolve(thread);
  await opening;
  await flush();

  expect(s.openChat).not.toHaveBeenCalled();
  expect(s.show).not.toHaveBeenCalled();
});

it("opens the PR thread when the user stayed put", async () => {
  vi.mocked(api.createProjectChat).mockResolvedValue(thread);
  const s = setup();

  await s.result().review(ref);

  expect(s.openChat).toHaveBeenCalledWith("pr-thread");
  expect(s.show).toHaveBeenCalledWith("changes");
});

it("doesn't switch to a review's thread once the user has left its project", async () => {
  const made = deferred<ChatSummary>();
  vi.mocked(api.createProjectChat).mockReturnValue(made.promise);
  writeDraft(threadDraftKey("new:a"), "Half a message");
  const s = setup(true);
  await flush();
  expect(api.createProjectChat).toHaveBeenCalledWith("a", { kind: "pr", ref });

  s.moveTo("b");
  made.resolve(thread);
  await flush();

  expect(s.setChatId).not.toHaveBeenCalled();
  // The draft stays on the new thread it was written in.
  expect(readDraft(threadDraftKey("new:a"))).toBe("Half a message");
  expect(readDraft(threadDraftKey("pr-thread"))).toBe("");
});

it("doesn't open a PR from the Pull requests page once the user went elsewhere", async () => {
  const made = deferred<ChatSummary>();
  vi.mocked(api.createProjectChat).mockReturnValue(made.promise);
  const s = setup();
  const project = {
    id: "a",
    repository: { owner: "o", name: "r" },
  } as Project;

  const opening = s.result().openInProject(project, ref);
  await flush();
  s.moveTo("b");
  made.resolve(thread);
  await opening;

  expect(s.navigate).not.toHaveBeenCalled();
  expect(s.show).not.toHaveBeenCalled();
});

function mountWithShell(project: Project, initialChats: ChatSummary[]) {
  let list = [...initialChats];
  vi.mocked(api.projectChats).mockImplementation(async () => [...list]);
  vi.mocked(api.createProjectChat).mockImplementation(async (projectId, scope) => {
    const created = {
      id: `made-${list.length + 1}`,
      projectId,
      scope,
      title: scope.kind === "pr" ? `PR #${scope.ref.number}` : "New chat",
      empty: true,
    } as ChatSummary;
    list = [...list, created];
    return created;
  });
  const view = { clear: vi.fn() } as unknown as ThreadView;
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const result = mount(
    () => {
      const nav = useShellNavigation([project], lock, view);
      const pulls = usePullThreads(nav, lock, vi.fn());
      return { nav, pulls };
    },
    (child) => createElement(QueryClientProvider, { client }, child),
  );
  return { result };
}

it("keeps the Review pane open when reviewing a PR whose existing thread had Review closed", async () => {
  localStorage.clear();
  const project = {
    id: "p-existing",
    name: "Relay",
    repository: { owner: "relaycodehq", name: "relay", server: "https://github.com" },
  } as Project;
  const pr31 = {
    owner: "relaycodehq",
    name: "relay",
    server: "https://github.com",
    number: 31,
  };
  const existing = {
    id: "chat-31",
    projectId: project.id,
    scope: { kind: "pr", ref: pr31 },
    title: "Deep dive code review with orchestrated agents",
  } as ChatSummary;
  const { result } = mountWithShell(project, [existing]);
  await flush();

  // Visit the existing thread with its Review pane closed so that state is remembered.
  update(() => result().nav.openChat(existing.id));
  await flush();
  expect(result().nav.panes.layout.open.changes).toBe(false);

  // Start a fresh thread, pick PR #31, and click "Review changes".
  update(() => result().nav.navigate(project, undefined, true));
  await flush();
  update(() => result().nav.newThreadIn({ kind: "pr", ref: pr31 }));
  await flush();
  update(() => result().nav.panes.show("changes"));
  await flush();

  expect(result().nav.chatId).toBe(existing.id);
  expect(result().nav.panes.layout.open.changes).toBe(true);
});

it("doesn't trap a typed draft in a redirect loop after reviewing an existing PR", async () => {
  localStorage.clear();
  const project = {
    id: "p-draft-trap",
    name: "Relay",
    repository: { owner: "relaycodehq", name: "relay", server: "https://github.com" },
  } as Project;
  const pr31 = {
    owner: "relaycodehq",
    name: "relay",
    server: "https://github.com",
    number: 31,
  };
  const existing = {
    id: "chat-31-trap",
    projectId: project.id,
    scope: { kind: "pr", ref: pr31 },
    title: "Deep dive code review with orchestrated agents",
  } as ChatSummary;
  const { result } = mountWithShell(project, [existing]);
  await flush();

  const draftId = result().nav.draftId;
  writeDraft(threadDraftKey(draftId), "Note before reviewing");
  update(() => result().nav.newThreadIn({ kind: "pr", ref: pr31 }));
  await flush();
  update(() => result().nav.panes.show("changes"));
  await flush();
  expect(result().nav.chatId).toBe(existing.id);

  // Returning to that draft from the sidebar must show the draft, not jump back.
  update(() => result().nav.navigate(project, undefined, draftId));
  await flush();
  expect(result().nav.chatId).toBeNull();
  expect(result().nav.panes.layout.open.changes).toBe(false);
});

it("doesn't carry the Review pane open when switching PRs from an empty PR thread", async () => {
  localStorage.clear();
  const project = {
    id: "p-switch-pr",
    name: "Relay",
    repository: { owner: "relaycodehq", name: "relay", server: "https://github.com" },
  } as Project;
  const pr31 = {
    owner: "relaycodehq",
    name: "relay",
    server: "https://github.com",
    number: 31,
  };
  const pr32 = {
    owner: "relaycodehq",
    name: "relay",
    server: "https://github.com",
    number: 32,
  };
  const { result } = mountWithShell(project, []);
  await flush();

  // Review PR #31 from a new thread -> creates an empty PR #31 thread with Review open.
  update(() => result().nav.newThreadIn({ kind: "pr", ref: pr31 }));
  await flush();
  update(() => result().nav.panes.show("changes"));
  await flush();
  expect(result().nav.chat?.scope).toEqual({ kind: "pr", ref: pr31 });
  expect(result().nav.panes.layout.open.changes).toBe(true);
  expect(loadDraftScope(`new:${project.id}`)).toEqual({ kind: "project" });

  // Picking PR #32 from that empty thread stays on a PR #32 draft until Review changes is clicked.
  update(() => result().nav.newThreadIn({ kind: "pr", ref: pr32 }));
  await flush();
  expect(result().nav.chatId).toBeNull();
  expect(result().nav.pull).toEqual(pr32);
  expect(result().nav.panes.layout.open.changes).toBe(false);
  expect(api.createProjectChat).toHaveBeenCalledTimes(1);
});

it("ignores archived and other-repository PR threads with the same number", async () => {
  localStorage.clear();
  const project = {
    id: "p-match",
    name: "Relay",
    repository: { owner: "relaycodehq", name: "relay", server: "https://github.com" },
  } as Project;
  const pr31 = {
    owner: "relaycodehq",
    name: "relay",
    server: "https://github.com",
    number: 31,
  };
  const archived = {
    id: "chat-archived-31",
    projectId: project.id,
    scope: { kind: "pr", ref: pr31 },
    archivedAt: 1000,
    title: "Old archived PR #31",
  } as ChatSummary;
  const otherRepo = {
    id: "chat-other-31",
    projectId: project.id,
    scope: {
      kind: "pr",
      ref: { owner: "other", name: "repo", server: "https://github.com", number: 31 },
    },
    title: "Other repo PR #31",
  } as ChatSummary;
  const { result } = mountWithShell(project, [archived, otherRepo]);
  await flush();

  update(() => result().nav.newThreadIn({ kind: "pr", ref: pr31 }));
  await flush();
  update(() => result().nav.panes.show("changes"));
  await flush();

  expect(api.createProjectChat).toHaveBeenCalledWith(project.id, {
    kind: "pr",
    ref: pr31,
  });
  expect(result().nav.chatId).not.toBe(archived.id);
  expect(result().nav.chatId).not.toBe(otherRepo.id);
});

it("creates a fresh PR #32 thread after reviewing an existing PR #31 thread", async () => {
  localStorage.clear();
  const project = {
    id: "p-31-then-32",
    name: "Relay",
    repository: { owner: "relaycodehq", name: "relay", server: "https://github.com" },
  } as Project;
  const pr31 = {
    owner: "relaycodehq",
    name: "relay",
    server: "https://github.com",
    number: 31,
  };
  const pr32 = {
    owner: "relaycodehq",
    name: "relay",
    server: "https://github.com",
    number: 32,
  };
  const existing31 = {
    id: "chat-31-seq",
    projectId: project.id,
    scope: { kind: "pr", ref: pr31 },
    title: "Deep dive code review with orchestrated agents",
  } as ChatSummary;
  const { result } = mountWithShell(project, [existing31]);
  await flush();

  update(() => result().nav.newThreadIn({ kind: "pr", ref: pr31 }));
  await flush();
  update(() => result().nav.panes.show("changes"));
  await flush();
  expect(result().nav.chatId).toBe(existing31.id);
  expect(result().nav.panes.layout.open.changes).toBe(true);

  update(() => result().nav.navigate(project, undefined, true));
  await flush();
  update(() => result().nav.newThreadIn({ kind: "pr", ref: pr32 }));
  await flush();
  update(() => result().nav.panes.show("changes"));
  await flush();

  expect(api.createProjectChat).toHaveBeenCalledWith(project.id, {
    kind: "pr",
    ref: pr32,
  });
  expect(result().nav.chatId).not.toBe(existing31.id);
  expect(result().nav.chat?.scope).toEqual({ kind: "pr", ref: pr32 });
  expect(result().nav.panes.layout.open.changes).toBe(true);
});
