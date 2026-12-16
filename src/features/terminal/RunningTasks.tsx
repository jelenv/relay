import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import { ChevronRight } from "lucide-react";
import { flushSync } from "react-dom";
import { useStoredFlag } from "../../lib/useStoredFlag";
import { useQuery } from "@tanstack/react-query";
import type { ChatSummary, Project } from "../../../shared/projects";
import type { ChecklistStep } from "../../../shared/agent-checklist";
import { api } from "../../lib/api";
import { ProgressSection } from "../agent-checklist/ProgressSection";
import { useWindowFocused } from "../../lib/window-focus";
import { ChangesSection, type CardChanges } from "./ChangesSection";
import { ComputerSection, type CardComputer } from "./ComputerSection";
import { RunningStripe } from "./RunningStripe";
import { useCostHistory } from "./TaskLoad";
import { TaskList } from "./TaskList";
import "./running-tasks.css";

/** The open card's width and inset from the pane's edge, and the gap it keeps from the text (running-tasks.css). */
const CARD = 280 + 14 + 14;
/** The thread's own padding on the left (.project-messages). */
const GUTTER = 50;
/** The narrowest the thread's column gets beside the open card; a narrower pane folds the card. */
const NARROWEST_COLUMN = 560;

/** Whether the pane is wide enough to keep the card open beside the thread, which makes room for it. */
function useRoomBeside(card: HTMLElement | null) {
  const [pane, setPane] = useState(0);
  // Measured before paint, so the card doesn't open for a frame and fold.
  useLayoutEffect(() => {
    const parent = card?.parentElement;
    if (!parent) return;
    setPane(parent.clientWidth);
    const observer = new ResizeObserver(() => setPane(parent.clientWidth));
    observer.observe(parent);
    return () => observer.disconnect();
  }, [card]);
  return pane - GUTTER - CARD >= NARROWEST_COLUMN;
}

/**
 * Marks the pane while the card is docked, which makes the thread room for
 * it, and while a press in the thread lasts, so a selection dragged under the
 * card ends in the thread's text. Attributes on the pane rather than `:has()`
 * in running-tasks.css: those made the browser recheck the pane on every
 * change inside a streaming answer.
 */
function usePaneMarks(card: HTMLElement | null, docked: boolean) {
  useLayoutEffect(() => {
    const pane = card?.parentElement;
    if (!pane) return;
    pane.toggleAttribute("data-tasks-docked", docked);
    return () => pane.removeAttribute("data-tasks-docked");
  }, [card, docked]);
  useEffect(() => {
    const pane = card?.parentElement;
    if (!pane) return;
    const release = () => pane.removeAttribute("data-thread-pressed");
    const press = (e: PointerEvent) => {
      if (e.button !== 0) return;
      if (!(e.target as Element).closest?.(".project-messages")) return;
      pane.setAttribute("data-thread-pressed", "");
      window.addEventListener("pointerup", release, { once: true });
      window.addEventListener("pointercancel", release, { once: true });
    };
    pane.addEventListener("pointerdown", press);
    return () => {
      pane.removeEventListener("pointerdown", press);
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
      release();
    };
  }, [card]);
}

const MORPH_MS = 300;
const EASE = "cubic-bezier(0.32, 0.72, 0, 1)";
const FROST = "color-mix(in srgb, var(--inbox) 55%, transparent)";
const STRIPE_BORDER = "color-mix(in srgb, var(--text) 10%, transparent)";

type MorphWay = "open" | "close" | null;

/**
 * Morphs the card's actual box (`width`, `height`, `border-radius`, background
 * and border colour) while crossfading the outgoing and incoming layers. Keeping
 * real box bounds preserves all four rounded borders and lets the thread's
 * `--thread-side-room` padding transition in exact lockstep from frame 0.
 */
function runBoxMorph(
  el: HTMLElement | null,
  way: "open" | "close",
  start: () => void,
  finish: () => void,
  isCurrent: () => boolean,
) {
  if (!el || matchMedia("(prefers-reduced-motion: reduce)").matches) {
    start();
    finish();
    return;
  }
  for (const a of el.getAnimations({ subtree: true })) a.cancel();
  const from = el.getBoundingClientRect();
  flushSync(start);
  const to = el.getBoundingClientRect();
  if (from.width <= 0 || from.height <= 0 || to.width <= 0 || to.height <= 0) {
    finish();
    return;
  }

  // Mid-morph the card wears the stripe's glass so the frost crossfades smoothly.
  el.style.backdropFilter = "blur(10px) saturate(1.5)";
  const openFrame = {
    width: `${way === "open" ? to.width : from.width}px`,
    height: `${way === "open" ? to.height : from.height}px`,
    borderRadius: "14px",
    backgroundColor: "var(--inbox)",
    borderColor: "var(--border)",
  };
  const closedFrame = {
    width: `${way === "open" ? from.width : to.width}px`,
    height: `${way === "open" ? from.height : to.height}px`,
    borderRadius: "16px",
    backgroundColor: FROST,
    borderColor: STRIPE_BORDER,
  };

  const outgoing = el.querySelector<HTMLElement>("[data-morph-out]");
  const incoming = el.querySelector<HTMLElement>("[data-morph-in]");
  const outAnim = outgoing?.animate(
    { opacity: [1, 0] },
    { duration: 85, easing: "ease-out", fill: "forwards" },
  );
  const inAnim = incoming?.animate(
    { opacity: [0, 1] },
    { duration: 185, delay: 95, easing: "ease-out", fill: "both" },
  );
  const boxAnim = el.animate(
    way === "open" ? [closedFrame, openFrame] : [openFrame, closedFrame],
    { duration: MORPH_MS, easing: EASE },
  );

  const settle = () => {
    if (!isCurrent()) return;
    outAnim?.cancel();
    inAnim?.cancel();
    el.style.removeProperty("backdrop-filter");
    finish();
  };
  boxAnim.finished.then(settle, settle);
}

/** Whether the card is folded into its stripe, and how it opens and folds. */
function useCardFold(card: HTMLElement | null) {
  const [folded, setFolded] = useStoredFlag("relay-tasks-collapsed");
  const [morphing, setMorphing] = useState<MorphWay>(null);
  const morphSeq = useRef(0);
  const roomy = useRoomBeside(card);
  // Without room it stays folded, and opens only until it's closed or the
  // room comes back; the choice saved for a roomy pane stays as it was.
  const [peeking, setPeeking] = useState(false);
  if (roomy && peeking) setPeeking(false);
  const collapsed = roomy ? folded : !peeking;
  // Open beside the thread, not over it: the thread makes room.
  const docked = roomy && !collapsed;
  usePaneMarks(card, docked);
  const toggle = () => {
    const way: "open" | "close" = collapsed ? "open" : "close";
    const id = ++morphSeq.current;
    runBoxMorph(
      card,
      way,
      () => {
        setMorphing(way);
        if (roomy) setFolded(!folded);
        else setPeeking(!peeking);
      },
      () => setMorphing(null),
      () => morphSeq.current === id,
    );
  };
  return { collapsed, docked, morphing, toggle };
}

/** The project's running tasks, polled; only an open card in front asks what each costs. */
function useProjectTasks(project: Project, collapsed: boolean) {
  // Each look reads the system's whole process list: on Windows, through WMI,
  // a look every 3 s costs ~4% of a core. Behind other windows a task can
  // show up to 30 s later; back in front, within 3 s. Only the open card in
  // front asks what each costs, which on Windows takes its counters too.
  const focused = useWindowFocused();
  const costed = focused && !collapsed;
  const tasks = useQuery({
    queryKey: ["project-tasks", project.id],
    queryFn: () => api.projectTasks(project.id, costed),
    refetchInterval: focused ? 3000 : 30_000,
    // Every fetch is a new point on the open card's CPU lines; folded, the
    // card changes only with the list.
    notifyOnChangeProps: costed ? ["data", "dataUpdatedAt"] : ["data"],
  });
  const { refetch } = tasks;
  // One list for both shapes, so the stripe and the card count the same tasks.
  useEffect(() => {
    if (costed) void refetch();
  }, [costed, refetch]);
  const list = tasks.data ?? [];
  const history = useCostHistory(list, tasks.dataUpdatedAt);
  return { list, history, costed };
}

/** The processes left running, which fold to their header; the fold is the same for every thread. */
function RunningSection({
  project,
  tasks,
  ...list
}: {
  project: Project;
  tasks: ReturnType<typeof useProjectTasks>;
  chats: ChatSummary[];
  onOpenChat: (chat: ChatSummary) => void;
}) {
  const [folded, setFolded] = useStoredFlag("relay-running-folded");
  return (
    <section className="running-tasks-section">
      <button
        type="button"
        className="running-tasks-label"
        aria-expanded={!folded}
        onClick={() => setFolded(!folded)}
      >
        <ChevronRight size={12} aria-hidden />
        Running <span>{tasks.list.length}</span>
      </button>
      {!folded && (
        <TaskList
          project={project}
          tasks={tasks.list}
          costed={tasks.costed}
          history={tasks.history}
          {...list}
        />
      )}
    </section>
  );
}

/**
 * The computer the project's threads run on, with its load, and the shell
 * processes Claude and Codex left running in the project, from any conversation.
 */
type RunningTasksProps = {
  project: Project;
  /** The other computer the thread runs on; none for this one. */
  computer?: CardComputer;
  /** The open thread works in a worktree, not the project's checkout. */
  inWorktree?: boolean;
  /** Where the open thread puts its folder and branch, while the card is open. */
  whereSlot?: Ref<HTMLElement>;
  chats: ChatSummary[];
  /** The open thread's Hand off button, given the card's button look. */
  handoff?: (className: string) => ReactNode;
  /** None where the thread has no changes of its own to show, as in a PR thread. */
  changes?: CardChanges;
  /** The steps of the checklist the open thread's agent is on. */
  checklist?: ChecklistStep[];
  /** The open thread; its checklist scrolls to its own step when it opens. */
  threadId?: string;
  onOpenChanges: () => void;
  onOpenChat: (chat: ChatSummary) => void;
};

/** The open card's sections, top to bottom. */
function CardSections({
  project,
  computer,
  whereSlot,
  chats,
  handoff,
  changes,
  checklist,
  threadId,
  onOpenChanges,
  onOpenChat,
  tasks,
  onFold,
}: RunningTasksProps & {
  tasks: ReturnType<typeof useProjectTasks>;
  onFold: () => void;
}) {
  return (
    <>
      <ComputerSection
        computer={computer}
        actions={handoff?.("running-card-button")}
        onFold={onFold}
      />
      <section className="running-where" ref={whereSlot} />
      {changes && <ChangesSection changes={changes} onOpen={onOpenChanges} />}
      {checklist && <ProgressSection key={threadId} steps={checklist} />}
      {!!tasks.list.length && (
        <RunningSection
          project={project}
          tasks={tasks}
          chats={chats}
          onOpenChat={onOpenChat}
        />
      )}
    </>
  );
}

export function RunningTasks(props: RunningTasksProps) {
  const { project, computer, inWorktree = false, checklist } = props;
  const [card, setCard] = useState<HTMLElement | null>(null);
  const { collapsed, docked, morphing, toggle } = useCardFold(card);
  const tasks = useProjectTasks(project, collapsed);
  const showStripe = collapsed || morphing === "open";
  const showBody = !collapsed || morphing === "close";
  return (
    <aside
      ref={setCard}
      className={`running-tasks${collapsed ? " collapsed" : ""}${docked ? " docked" : ""}${morphing ? " morphing" : ""}`}
      aria-label="Running processes"
    >
      {showStripe && (
        <div
          className={
            morphing === "open"
              ? "running-morph-overlay running-morph-stripe"
              : "running-stripe-wrap"
          }
          data-morph-out={morphing === "open" ? "" : undefined}
          data-morph-in={morphing === "close" ? "" : undefined}
        >
          <RunningStripe
            computer={computer}
            inWorktree={inWorktree}
            checklist={checklist}
            running={tasks.list.length}
            onOpen={toggle}
          />
        </div>
      )}
      {showBody && (
        <div
          className={`running-card-body${morphing === "close" ? " running-morph-overlay running-morph-body" : ""}`}
          data-morph-out={morphing === "close" ? "" : undefined}
          data-morph-in={morphing === "open" ? "" : undefined}
        >
          <CardSections {...props} tasks={tasks} onFold={toggle} />
        </div>
      )}
    </aside>
  );
}
