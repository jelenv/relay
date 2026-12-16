// A thread's agent moving it into a worktree in the middle of its answer.

import { randomUUID } from "node:crypto";
import { errorMessage } from "../../shared/error-message";
import type { ChatWorktree, ProjectChat } from "../../shared/projects";
import { threadsSharing } from "../../shared/projects";
import { sentAgent } from "../../shared/recipient";
import { noteWorkspaceMove } from "../../shared/workspace-moves";
import { agentRuntime } from "../agents";
import {
  assertAntigravityCanMove,
  cancelAntigravityTurn,
  workspaceMoveStop,
} from "../agents/acp";
import {
  copyIntoWorktree,
  createWorktree,
  existingBranch,
  fetchStart,
  newBranchProblem,
} from "../git/worktrees";
import type { ActiveChat } from "./active";
import { carriedOn } from "./carry-on";
import type { ChatCore } from "./core";
import { holdQueueBack } from "./queue";
import { dropAntigravitySessions } from "./sessions";
import { endAnswerAfterMove, queueCarryOn } from "./start-folder";
import type { WorktreeSetup } from "./worktree-setup";
import type { ThreadWorktrees } from "./worktrees";

/** What an agent asks for when it moves its thread into a worktree. */
export interface WorktreeRequest {
  branch?: string;
  uncommitted?: boolean;
}

/** What a thread's other agents hear came into the worktree with it; see `turn-prompt`. */
function whatCameAlong(copy: boolean | undefined, existing: boolean) {
  if (existing) return { joined: true as const };
  return copy ? { copied: true as const } : { fresh: true as const };
}

export class WorktreeEntry {
  constructor(
    private core: ChatCore,
    /** The folder Relay makes threads' worktrees in. */
    private folder: string,
    private setup: WorktreeSetup,
    private repo: Pick<ThreadWorktrees, "inRepo" | "inRepoSettled">,
  ) {}

  /**
   * Moves a project-folder thread into a worktree while its agent answers,
   * at the agent's asking: the worktree of an existing `branch`, shared with
   * whoever works there, or one of its own from the checkout's commit, with
   * a copy of its uncommitted edits when `uncommitted`. Unlike `move`, the
   * project folder keeps its edits, since other threads may be at work
   * there. The agent runs a new folder's setup during its answer. Relay
   * runs setup for Antigravity before opening its replacement session.
   */
  enter(id: string, request: WorktreeRequest) {
    return this.core.control(id, async () => {
      const chat = await this.core.storage.load(id);
      await this.assertInProjectFolder(chat);
      const root = await this.core.projects.root(chat.projectId);
      const active = this.core.active.get(id);
      const caller = active?.input ?? chat.lastInput;
      const provider = caller && sentAgent(caller);
      const antigravity =
        active?.input && provider === "antigravity" ? active : undefined;
      const { copied, existing, freshFolder } = await this.enteredWorktree(
        chat,
        root,
        request,
        antigravity,
      ).catch(async (error) => {
        await this.reportStoppedMove(chat, antigravity, error);
        throw error;
      });
      const made = { ...chat.worktree!, path: chat.worktree!.path! };
      const asker = provider
        ? `${provider}:${antigravity?.input?.parentId ?? "main"}`
        : undefined;
      // Antigravity's next session couldn't hear the tool's reply.
      const owed = Object.keys(chat.scopeHeard ?? {}).filter(
        (key) => antigravity || key !== asker,
      );
      if (antigravity && asker && !owed.includes(asker)) owed.push(asker);
      noteWorkspaceMove(chat, {
        how: "moved",
        to: made.path,
        ...(made.branch ? { branch: made.branch } : {}),
        unasked: true,
        ...(provider ? { by: provider } : {}),
      });
      if (owed.length)
        chat.movedIn = {
          from: root,
          to: made.path,
          owed,
          ...whatCameAlong(request.uncommitted, existing),
        };
      await this.core.storage.save(chat);
      if (!antigravity) await active?.moved?.(made.path);
      // Whoever made the folder sets it up; the agent waits for a run going.
      if (!freshFolder) await this.setup.settled(made.path);
      const sharing = threadsSharing(this.core.store.get().chats ?? [], chat);
      const setup = !antigravity && freshFolder && this.setup.command(chat);
      const env = await this.setup.env(chat);
      const endNow = antigravity
        ? undefined
        : endAnswerAfterMove(provider, made.path);
      return {
        folder: made.path,
        branch: made.branch,
        ...(made.from ? { from: made.from } : {}),
        ...(made.wanted ? { notOnWantedBranch: made.wanted.problem } : {}),
        ...(sharing.length
          ? { sharedWithThreads: sharing.map((c) => c.title) }
          : {}),
        ...(request.uncommitted ? { uncommittedFilesCopied: copied } : {}),
        ...(setup ? { setupCommand: setup } : {}),
        ...(Object.keys(env).length ? { environment: env } : {}),
        ...(endNow ? { endThisAnswer: endNow } : {}),
      };
    });
  }

  /** The stopped agent can no longer show an MCP error in its answer. */
  private async reportStoppedMove(
    chat: ProjectChat,
    antigravity: ActiveChat | undefined,
    error: unknown,
  ) {
    if (antigravity?.abort.signal.reason !== workspaceMoveStop) return;
    await antigravity.ended;
    holdQueueBack(chat);
    const message = antigravity.answer?.();
    if (message) {
      (message.trace ??= []).push({
        kind: "commentary",
        id: randomUUID(),
        text: `Could not move to a worktree. ${errorMessage(error)}`,
      });
      message.version++;
      this.core.emit({ chatId: chat.id, message: structuredClone(message) });
    }
    await this.core.storage.save(chat);
  }

  /** Stops the old process before Git creates a folder for a move it may have to refuse. */
  private async stopAntigravity(chat: ProjectChat, antigravity?: ActiveChat) {
    const input = antigravity?.input;
    const saved = [chat.sessions, ...Object.values(chat.replySessions ?? {})];
    if (
      !antigravity &&
      !saved.some((sessions) => sessions?.antigravity?.thread)
    )
      return;
    const keys = this.core.sessions.of(chat.id);
    assertAntigravityCanMove(keys);
    const activeKey = antigravity
      ? this.core.sessions.key(chat.id, input?.parentId ?? undefined)
      : undefined;
    const otherKeys = keys.filter((key) => key !== activeKey);
    const runtime = agentRuntime("antigravity");
    // Stop idle sibling processes before aborting the active turn so a failed
    // sibling stop refuses the move cleanly over MCP without cancelling it.
    for (const key of otherKeys)
      await runtime.closeSession(key, { waitForExit: true });
    const carryOn = !!input && !antigravity.abort.signal.aborted;
    if (carryOn) {
      antigravity.keepsQueue = true;
      antigravity.abort.abort(workspaceMoveStop);
    }
    // Antigravity can accept a new cwd on resume while keeping the old
    // command directory. End its old turn before publishing the move.
    if (activeKey && keys.includes(activeKey)) {
      try {
        await runtime.closeSession(activeKey, { waitForExit: true });
      } catch (error) {
        if (carryOn) cancelAntigravityTurn(activeKey);
        throw error;
      }
    }
    await antigravity?.ended;
    await this.core.sessions.keepSubagents(chat.id);
    for (const key of keys) await runtime.closeSession(key);
    return carryOn ? input : undefined;
  }

  private claimEntry(
    chat: ProjectChat,
    worktree: ChatWorktree,
    antigravity: ActiveChat | undefined,
    interruptedInput: ProjectChat["lastInput"],
  ) {
    if (antigravity && !this.core.active.hasSide(chat.id))
      this.core.sessions.close(chat.id);
    if (interruptedInput)
      queueCarryOn(chat, interruptedInput, "antigravity", worktree.path!);
    return this.claim(chat, worktree, antigravity ? "relay" : "agent");
  }

  /**
   * Puts `chat` on existing `branch`, picked by the user, wherever carrying
   * it on goes: the folder it's checked out in, shared with whoever works
   * there, or a worktree of its own on it, set up with the thread's next
   * message. Saved in the repository's queue, so a thread dropping that
   * folder sees this one in it; letting go of where the thread was is the
   * caller's, under the thread's control. A remote branch was fetched before.
   */
  carryOnto(chat: ProjectChat, root: string, branch: string) {
    return this.repo.inRepoSettled(root, async () => {
      const worktree = await carriedOn(
        this.core,
        this.folder,
        chat,
        root,
        branch,
        chat.title,
      );
      await this.claim(chat, worktree, "relay");
      return worktree;
    });
  }

  /** Refuses a thread that isn't a repository thread working in the project folder. */
  private async assertInProjectFolder(chat: ProjectChat) {
    if (chat.worktree)
      throw new Error(
        chat.worktree.path && !chat.worktree.removedAt
          ? `This thread already works in its own worktree, ${chat.worktree.path}${chat.worktree.branch ? ` on ${chat.worktree.branch}` : ""}.`
          : "This thread already has its own worktree.",
      );
    if (chat.scope.kind !== "project" || chat.reviewer)
      throw new Error("Only repository threads can work in a worktree.");
    if ((await this.core.projects.inspect(chat.projectId)).plain)
      throw new Error("Worktrees need a Git repository.");
    if (chat.activeAgentWorktree)
      throw new Error(
        `This thread works in ${chat.activeAgentWorktree.path}, a worktree it made earlier. The user can switch it back to the project folder first.`,
      );
  }

  /**
   * Puts the thread in the worktree `enter` found or made for it, saved
   * before the repository's queue lets go, so a thread dropping that folder
   * sees this one in it. An existing branch goes wherever carrying it on
   * goes: the folder a thread or the user has it checked out in, else a new
   * one on it. `freshFolder` when Relay made the folder just now.
   */
  private async enteredWorktree(
    chat: ProjectChat,
    root: string,
    { branch, uncommitted: copy }: WorktreeRequest,
    antigravity: ActiveChat | undefined,
  ) {
    const found = branch ? await existingBranch(root, branch) : undefined;
    if (branch && found) {
      if (found.inCheckout)
        throw new Error(
          `${found.branch} is the project folder's own branch, where this thread works already.`,
        );
      if (copy)
        throw new Error(
          `${branch} already exists, and joining it brings no uncommitted edits along. Leave out uncommitted to work on it.`,
        );
      // Outside the queue, like a thread carrying a branch on with its first message.
      await fetchStart(root, { on: branch });
      const interruptedInput = await this.stopAntigravity(chat, antigravity);
      return this.repo.inRepoSettled(root, async () => {
        const worktree = await carriedOn(
          this.core,
          this.folder,
          chat,
          root,
          branch,
          chat.title,
        );
        await this.claimEntry(chat, worktree, antigravity, interruptedInput);
        const freshFolder = worktree.setup === "pending";
        return { copied: 0, existing: true, freshFolder };
      });
    }
    const problem = branch && (await newBranchProblem(root, branch));
    if (problem) throw new Error(problem);
    const interruptedInput = await this.stopAntigravity(chat, antigravity);
    return this.repo.inRepo(root, async () => {
      const { worktree, copied } = copy
        ? await copyIntoWorktree(
            root,
            this.folder,
            chat.title,
            root,
            chat.id,
            branch,
          )
        : {
            worktree: await createWorktree(
              root,
              this.folder,
              chat.title,
              branch ? { named: branch } : undefined,
            ),
            copied: 0,
          };
      await this.claimEntry(chat, worktree, antigravity, interruptedInput);
      return { copied, existing: false, freshFolder: true };
    });
  }

  /** Saves the thread as working in `worktree`; when its agent runs a new folder's setup itself, Relay won't. */
  private async claim(
    chat: ProjectChat,
    worktree: ChatWorktree,
    setsUp: "agent" | "relay",
  ) {
    dropAntigravitySessions(chat);
    const { included: _, ...kept } = worktree;
    chat.worktree = setsUp === "relay" ? worktree : { ...kept, setup: "done" };
    chat.branch = worktree.branch;
    delete chat.commit;
    await this.core.storage.save(chat);
  }
}
