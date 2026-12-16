// What every thread the sidebar lists shares: its rows in Projects, Scratchpad
// and search, its right-click menu, and its name field.
import { ContextMenu } from "@base-ui/react/context-menu";
import { Archive, Pin, PinOff } from "lucide-react";
import {
  threadTitleSchema,
  type ChatSummary,
  type Project,
} from "../../../shared/projects";
import type { ThreadActions } from "./useThreadActions";
import { NameInput } from "../../ui/NameInput";
import { ThreadMenu } from "./ThreadMenu";
import { StatusMark } from "./ThreadStatus";
import { ThreadLine } from "./ThreadLine";
import { useTitleFade } from "./useTitleFade";

const THREADS_PER_PROJECT = 5;

const scrollIntoView = (row: HTMLElement | null) =>
  row?.scrollIntoView({ block: "nearest" });
const STALE_AFTER = 24 * 60 * 60 * 1000;

/** How the sidebar shows and acts on any thread it lists. */
export interface SidebarRows {
  /** The open thread. */
  chatId: string | undefined;
  now: number;
  unread: (c: ChatSummary) => boolean;
  projects: Map<string, Project>;
  actions: ThreadActions;
  /** The app's Settings value; a project's own setting goes first. */
  autoSettleDays: number | null | undefined;
  /** The settle shortcut, shown on the open thread. */
  settleKeys: string;
}

/** A thread's name: dimmed while it's generated again, faded where it's cut off. */
export function ThreadTitle({
  className,
  title,
  regenerating,
}: {
  className: string;
  title: string;
  regenerating: boolean;
}) {
  const fade = useTitleFade(title);
  return (
    <span
      ref={fade}
      className={`${className} ${regenerating ? "sb-title-regenerating" : ""}`}
      title={title}
      aria-busy={regenerating || undefined}
    >
      {title}
    </span>
  );
}

/** A long thread list's first `pages` pages; pinned ones lead. */
export function firstThreads(chats: ChatSummary[], pages: number) {
  const listed = [...chats].sort((a, b) => +!!b.pinnedAt - +!!a.pinnedAt);
  return listed.slice(0, pages * THREADS_PER_PROJECT);
}

/** The row under a long thread list: its next page, and back to the first. */
export function ShowMore({
  total,
  pages,
  onMore,
  onLess,
}: {
  total: number;
  pages: number;
  onMore: () => void;
  onLess: () => void;
}) {
  if (total <= THREADS_PER_PROJECT) return null;
  const left = total - pages * THREADS_PER_PROJECT;
  return (
    <div className="sb-show-more">
      {left > 0 && (
        <button className="sb-thread sb-ghost" onClick={onMore}>
          <span className="sb-thread-title">
            Show {Math.min(THREADS_PER_PROJECT, left)} more
          </span>
        </button>
      )}
      {pages > 1 && (
        <button className="sb-thread sb-ghost sb-show-less" onClick={onLess}>
          <span className="sb-thread-title">Show less</span>
        </button>
      )}
    </div>
  );
}

/** Right-click on a thread anywhere in the sidebar. */
export function ThreadRowMenu({
  chat: c,
  rows: { chatId, now, unread, projects, actions, autoSettleDays, settleKeys },
}: {
  chat: ChatSummary;
  rows: SidebarRows;
}) {
  const project = projects.get(c.projectId);
  const own = project?.settings;
  return (
    <ThreadMenu
      chat={c}
      projectName={project?.name}
      projectPath={project?.path}
      now={now}
      unread={unread(c)}
      regenerating={actions.regenerating.has(c.id)}
      reloading={actions.reloading.has(c.id)}
      autoSettleDays={
        own?.autoSettleDays === undefined ? autoSettleDays : own.autoSettleDays
      }
      settleOnCommit={own?.settleOnCommit}
      settleKeys={c.id === chatId ? settleKeys : undefined}
      canMove={
        c.scope.kind === "project" &&
        !project?.plain &&
        !c.worktree &&
        !c.agentWorktrees?.length
      }
      onAction={(action) => actions.act(c, action)}
    />
  );
}

/** The thread's name field, in place of its title. */
export function ThreadRename({
  chat: c,
  actions,
  className,
}: {
  chat: ChatSummary;
  actions: ThreadActions;
  className: string;
}) {
  // Inside a card the row's own click and keys would open the thread.
  return (
    <span
      className="sb-thread-rename"
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <NameInput
        label="Thread name"
        initial={c.title}
        schema={threadTitleSchema}
        placeholder="Thread name"
        className={className}
        onCancel={() => actions.setRenaming(undefined)}
        onSubmit={(title) => {
          actions.setRenaming(undefined);
          void actions.rename(c, title);
        }}
      />
    </span>
  );
}

/** A thread in a project's, Scratchpad's or the search's list. */
export function ThreadRow({
  chat: c,
  rows,
  withProject = false,
  highlighted = false,
}: {
  chat: ChatSummary;
  rows: SidebarRows;
  /** Its project's name instead of a PR number, among other projects' threads. */
  withProject?: boolean;
  /** The search result Enter opens. */
  highlighted?: boolean;
}) {
  const { chatId, now, unread, projects, actions } = rows;
  const hasRef =
    !!(c.branch || c.commit) && !projects.get(c.projectId)?.scratch;
  const stale =
    now - c.updated > STALE_AFTER &&
    chatId !== c.id &&
    !c.running &&
    !c.waiting &&
    !unread(c);
  if (actions.renaming === c.id)
    return (
      <div className="sb-thread-row">
        <ThreadRename
          chat={c}
          actions={actions}
          className="sb-group-input sb-thread-input"
        />
      </div>
    );
  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger className={`sb-thread-row ${stale ? "stale" : ""}`}>
        <button
          ref={highlighted ? scrollIntoView : undefined}
          className={`sb-thread ${chatId === c.id ? "selected" : ""} ${unread(c) ? "unread" : ""} ${highlighted ? "highlighted" : ""}`}
          title={c.title}
          onClick={() => actions.open(c)}
        >
          <span className="sb-thread-content">
            <ThreadTitle
              className="sb-thread-title"
              title={c.title}
              regenerating={actions.regenerating.has(c.id)}
            />
            <ThreadLine chat={c} showRef={hasRef} />
          </span>
          {withProject && (
            <small className="sb-thread-project">
              {projects.get(c.projectId)?.name}
            </small>
          )}
          {c.scope.kind === "pr" && !withProject && (
            <small className="sb-thread-pr">#{c.scope.ref.number}</small>
          )}
          <StatusMark chat={c} unread={unread(c)} now={now} />
        </button>
        <span className="sb-thread-actions">
          <button
            className="sb-thread-action"
            title={c.pinnedAt ? "Unpin" : "Pin"}
            aria-label={`${c.pinnedAt ? "Unpin" : "Pin"} ${c.title}`}
            onClick={() =>
              void actions.triage(c, { kind: "pin", pinned: !c.pinnedAt })
            }
          >
            {c.pinnedAt ? <PinOff size={13} /> : <Pin size={13} />}
          </button>
          {!c.running && !c.pending?.length && !c.nextSend && (
            <button
              className="sb-thread-action sb-thread-archive"
              title="Archive"
              aria-label={`Archive ${c.title}`}
              onClick={() => void actions.triage(c, { kind: "archive" })}
            >
              <Archive size={13} />
            </button>
          )}
        </span>
      </ContextMenu.Trigger>
      <ThreadRowMenu chat={c} rows={rows} />
    </ContextMenu.Root>
  );
}
