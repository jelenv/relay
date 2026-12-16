import { openPath } from "./open-path";
import { existsSync } from "node:fs";
import { shell } from "electron";
import { z } from "zod";
import { agentResponseSchema } from "../../shared/agent-modes";
import {
  chatScopeSchema,
  chatTriageSchema,
  chatWorkspaceSchema,
  knownMessagesSchema,
  linkedFoldersSchema,
  projectChatSendSchema,
  resumeSettingsSchema,
  worktreeStartSchema,
} from "../../shared/projects";
import { idSchema } from "../../shared/validation";
import { terminalSessionPickSchema } from "../../shared/terminal-sessions";
import { watchCloses } from "../../shared/watch";
import { workingPathSchema } from "../../shared/working-tree";
import { workspaceId } from "../../shared/workspaces";
import { rememberSent } from "../agents/new-thread-models";
import { checkNewLinks } from "../projects/folder-inspect";
import {
  optional,
  takes,
  type ApiContext,
  type Handlers,
} from "./context";

const agentIdSchema = z.string().min(1).max(200);
const branchSchema = z.string().trim().min(1).max(250);

/** A new thread; folders linked to it before it was made are checked first. */
function newThread({ projects, projectChats }: ApiContext) {
  return takes(
    [
      idSchema,
      chatScopeSchema,
      optional(chatWorkspaceSchema),
      optional(branchSchema),
      optional(linkedFoldersSchema),
      optional(worktreeStartSchema),
      optional(z.uuid()),
    ],
    async (id, scope, workspace, branch, links, start, threadId) => {
      links = await checkNewLinks(links, undefined, projects.get(id).path);
      return projectChats.create(id, scope, workspace, {
        id: threadId,
        branch,
        links,
        start,
      });
    },
  );
}

/** Project threads: their turns, agents, worktrees and sharing. */
export function chatHandlers(ctx: ApiContext) {
  const { store, projectChats, pullMerges } = ctx;
  // An Always in any thread turns driving on; Settings shows it in every window.
  projectChats.driving.onChange((on) =>
    ctx.window.send("relay:thread-driving", on),
  );
  return {
    projectChats: takes([idSchema], (id) => ctx.listChats(id)),
    createProjectChat: newThread(ctx),
    setProjectChatLinks: takes(
      [idSchema, linkedFoldersSchema],
      async (id, links) => {
        const chat = await projectChats.get(id);
        links = await checkNewLinks(
          links,
          chat.links,
          ctx.projects.get(chat.projectId).path,
        );
        return projectChats.setLinks(id, links);
      },
    ),
    promoteProjectChatLink: takes(
      [idSchema, z.string().min(1).max(4096)],
      async (id, path) => {
        const result = await projectChats.promoteLink(id, path);
        projectChats.summariesChanged(result.project.id);
        return result;
      },
    ),
    worktreeBranch: takes([idSchema, branchSchema], (projectId, branch) =>
      projectChats.worktrees.branch(projectId, branch),
    ),
    projectChat: takes(
      [idSchema, optional(knownMessagesSchema)],
      async (id, known) => {
        const chat = known
          ? await projectChats.changes(id, known)
          : await projectChats.get(id);
        projectChats.ensureTitle(id);
        return chat;
      },
    ),
    triageProjectChat: takes([idSchema, chatTriageSchema], (id, triage) =>
      projectChats.triage(id, triage),
    ),
    deleteProjectChat: takes([idSchema], async (id) => {
      const gone = await projectChats.triaging.delete(id);
      for (const chatId of gone) letGoOfDeleted(ctx, chatId);
      return gone;
    }),
    forkProjectChat: takes([idSchema, optional(idSchema)], (id, messageId) =>
      projectChats.fork(id, messageId),
    ),
    terminalSessions: takes([idSchema], (id) =>
      projectChats.terminalSessions(id),
    ),
    continueTerminalSession: takes(
      [
        idSchema,
        terminalSessionPickSchema,
        optional(chatWorkspaceSchema),
        optional(branchSchema),
        optional(linkedFoldersSchema),
      ],
      async (id, pick, workspace, branch, links) => {
        links = await checkNewLinks(
          links,
          undefined,
          ctx.projects.get(id).path,
        );
        return projectChats.continueTerminalSession(
          id,
          pick,
          workspace,
          branch,
          links,
        );
      },
    ),
    regenerateProjectChatTitle: takes([idSchema], (id) =>
      projectChats.regenerateTitle(id),
    ),
    renameProjectChat: takes([idSchema, z.string()], (id, title) =>
      projectChats.rename(id, title),
    ),
    detachProjectChat: takes([idSchema], (id) => projectChats.detach(id)),
    threadDriving: () => projectChats.driving.allowed(),
    saveThreadDriving: takes([z.boolean()], async (enabled) => {
      await projectChats.driving.allow(enabled);
      return projectChats.driving.allowed();
    }),
    markProjectChatSeen: takes(
      [idSchema, z.number().int().min(0)],
      (id, seenAt) => projectChats.markSeen(id, seenAt),
    ),
    sendProjectChat: takes(
      [idSchema, projectChatSendSchema],
      async (id, send) => {
        const sent = await projectChats.sendYours(id, send);
        await rememberSent(store, send);
        return sent;
      },
    ),
    resumeProjectChat: takes(
      [idSchema, optional(resumeSettingsSchema)],
      (id, settings) => projectChats.resume(id, settings),
    ),
    compactProjectChat: takes(
      [idSchema, optional(idSchema), optional(z.string().trim().max(4000))],
      (id, parentId, instructions) =>
        projectChats.compact(id, parentId, instructions || undefined),
    ),
    reloadProjectChatSession: takes([idSchema], (id) =>
      projectChats.sessionControls.reload(id),
    ),
    rerunWorktreeSetup: takes([idSchema, idSchema], (id, messageId) =>
      projectChats.rerunWorktreeSetup(id, messageId),
    ),
    projectChatQueueAction: takes(
      [
        idSchema,
        z.enum(["remove", "steer", "move"]),
        idSchema,
        optional(z.number().int().min(0).max(20)),
      ],
      (id, action, messageId, index) =>
        projectChats.queueAction(id, action, messageId, index),
    ),
    respondProjectChat: takes(
      [idSchema, idSchema, agentResponseSchema],
      (id, requestId, response) =>
        projectChats.respond(id, requestId, response),
    ),
    answerProjectChatQuestion: takes(
      [idSchema, idSchema, agentIdSchema, agentResponseSchema],
      (id, messageId, itemId, response) =>
        projectChats.answerQuestion(id, messageId, itemId, response),
    ),
    setProjectChatQuestionDismissed: takes(
      [idSchema, idSchema, agentIdSchema, z.boolean()],
      (id, messageId, itemId, dismissed) =>
        projectChats.setQuestionDismissed(id, messageId, itemId, dismissed),
    ),
    cancelProjectChat: takes(
      [
        idSchema,
        optional(z.object({ steers: z.boolean().optional() }).strict()),
      ],
      (id, options) => projectChats.cancel(id, options ?? {}),
    ),
    resolveStoppedWork: takes(
      [idSchema, z.enum(["resume", "dismiss"])],
      (id, action) => projectChats.resolveStoppedWork(id, action),
    ),
    setLimitResume: takes([idSchema, z.boolean()], (id, on) =>
      projectChats.setLimitResume(id, on),
    ),
    stopProjectChatPending: takes([idSchema, agentIdSchema], (id, pendingId) =>
      projectChats.stopPending(id, pendingId),
    ),
    projectChatAgents: takes([idSchema], (id) => projectChats.agents(id)),
    projectChatContext: takes([idSchema, optional(idSchema)], (id, parentId) =>
      projectChats.contextReport(id, parentId),
    ),
    projectChatAgent: takes([idSchema, agentIdSchema], (id, agentId) =>
      projectChats.agentRun(id, agentId),
    ),
    stopProjectChatAgent: takes([idSchema, agentIdSchema], (id, agentId) =>
      projectChats.stopAgent(id, agentId),
    ),
    projectTurnDiff: takes(
      [idSchema, idSchema, workingPathSchema],
      (chatId, messageId, path) =>
        projectChats.files.diff(chatId, messageId, path),
    ),
    revealProjectTurnFile: takes(
      [idSchema, idSchema.nullable(), workingPathSchema],
      async (chatId, messageId, path) => {
        const file = await projectChats.files.path(chatId, messageId, path);
        if (!existsSync(file)) throw new Error("That file is gone from disk.");
        shell.showItemInFolder(file);
      },
    ),
    rewindProjectTurn: takes(
      [
        idSchema,
        idSchema,
        z.array(workingPathSchema).max(1000).nullable(),
        z.enum(["revert", "redo"]),
        z.boolean(),
      ],
      (chatId, messageId, paths, mode, force) =>
        projectChats.rewindTurn(chatId, messageId, paths, mode, force),
    ),
    projectWorktree: takes([idSchema], async (chatId) => {
      const status = await projectChats.worktreeStatus(chatId);
      if (
        status.pr &&
        !status.landed &&
        (await pullMerges.check(chatId, status.pr.number))
      )
        return projectChats.worktreeStatus(chatId);
      return status;
    }),
    worktreeGoesOnDelete: takes([idSchema], (chatId) =>
      projectChats.worktrees.goesOnDelete(chatId),
    ),
    projectWorktreeDiff: takes([idSchema, workingPathSchema], (chatId, path) =>
      projectChats.worktrees.diff(chatId, path),
    ),
    removeProjectWorktree: takes([idSchema], (chatId) =>
      projectChats.worktrees.remove(chatId),
    ),
    projectWorktreeMove: takes([idSchema], (chatId) =>
      projectChats.worktrees.movePreview(chatId),
    ),
    moveProjectChatToWorktree: takes([idSchema], (chatId) =>
      projectChats.worktrees.move(chatId),
    ),
    projectChatWorkOn: takes([idSchema, branchSchema], async (chatId, branch) => {
      const moved = await projectChats.worktrees.branches.workOn(chatId, branch);
      // The thread's workspace id names its new folder now.
      ctx.treeWatch?.moved(workspaceId(moved.projectId, chatId));
      return moved;
    }),
    revealProjectWorktree: takes([idSchema], (chatId) =>
      openPath(projectChats.worktrees.path(chatId)),
    ),
    revealAgentWorktree: takes(
      [idSchema, z.string().max(4096)],
      (chatId, path) =>
        openPath(projectChats.agentWorkspaces.path(chatId, path)),
    ),
    selectAgentWorktree: takes(
      [idSchema, z.string().min(1).max(4096).nullable()],
      (chatId, path) => projectChats.agentWorkspaces.select(chatId, path),
    ),
    agentWorktreeRecreatable: takes([idSchema], (chatId) =>
      projectChats.agentWorkspaces.recreatable(chatId),
    ),
    recreateAgentWorktree: takes([idSchema], (chatId) =>
      projectChats.agentWorkspaces.recreate(chatId),
    ),
    closeWatchNote: takes(
      [idSchema, idSchema, idSchema, z.enum(watchCloses), z.boolean()],
      (id, messageId, noteId, how, read) =>
        projectChats.closeWatchNote(id, messageId, noteId, how, read),
    ),
    watchSpend: () => projectChats.watchSpend(7),
    predictionSpend: () => projectChats.predictionSpend(7),
    seePrediction: takes(
      [idSchema, idSchema, z.enum(["shown", "dismissed"])],
      (id, messageId, how) => projectChats.seePrediction(id, messageId, how),
    ),
    watchReview: () => projectChats.watchReview(7),
    judgeWatchNotes: () => projectChats.judgeWatchNotes(7),
  } satisfies Handlers;
}

/** A deleted thread's window and pages close; nothing remembers them. */
function letGoOfDeleted(ctx: ApiContext, chatId: string) {
  ctx.window.threads.closeDeleted(chatId);
  ctx.drafts.forgetThreads([chatId]);
  void ctx.previews
    ?.closeThread(chatId)
    .catch((e) => console.warn("Could not forget a deleted thread's pages:", e));
}
