import type { AgentResponse } from "../agent-modes";
import type { AgentProvider } from "../agents";
import type { MergeBranch, MergePlan, MergeResult } from "../branch-merge";
import type {
  BranchAction,
  BranchChanges,
  BranchCounts,
  BranchList,
} from "../branches";
import type {
  ProjectCheckInfo,
  ProjectCheckState,
  SymbolQuery,
  SymbolResult,
} from "../checks";
import type { CiStatus } from "../ci";
import type { ProviderCommand } from "../commands";
import type { ContextReport } from "../context-report";
import type { PartialCommitApi } from "../commit-split";
import type { BlameApi } from "../file-authors";
import type { OpenWithApi } from "../open-with";
import type { HelperPick } from "../settings";
import type { ElsewhereChanges } from "../elsewhere";
import type { ThreadNotesApi } from "../thread-notes";
import type { ProjectChatsEvent } from "../events";
import type { ProjectChatPush } from "../chat-pushes";
import type { NewsItem } from "../thread-news";
import type { CommitDetail, CommitLog, HistoryScope } from "../history";
import type { DirListing, FileInfo, FilePreview } from "../project-files";
import type { ChatMediaApi } from "./media-api";
import type { ProjectFoldersApi } from "./folders-api";
import type { ProjectSecretsApi } from "../secret-request";
import type { PeerMessagesApi } from "../peer-messages";
import type {
  BranchPull,
  CreatedPullRequest,
  CreatePullRequest,
  PullRequestPlan,
} from "../pull-request-create";
import type {
  TerminalSession,
  TerminalSessionPick,
} from "../terminal-sessions";
import type { SubagentDetail, SubagentRun } from "../subagents";
import type { FilePair, LocalFile, Page, ProjectPull } from "../types";
import type {
  ChangeArea,
  GitAction,
  RebaseResult,
  WorkingTree,
} from "../working-tree";
import type { ProjectCouncilApi } from "./council-api";
import type { LinkedFolder } from "./links";
import type { WorktreeStart } from "./worktrees";
import type { Project, ProjectSettings } from "./project";
import type { ResumeSettings, ProjectChatSend } from "./send";
import type { KnownMessages, ProjectChatPatch } from "./sync";
import type {
  ChatScope,
  ChatSummary,
  ChatTriage,
  ChatWorkspace,
} from "./threads";
import type { WorktreeBranch, WorktreeMove, WorktreeStatus } from "./worktrees";

// Calls taking `where` accept a workspace id (see shared/workspaces.ts):
// the checkout, or a thread's worktree.

export interface ProjectApi
  extends
    ProjectListApi,
    ProjectFoldersApi,
    ProjectSecretsApi,
    ProjectChatApi,
    ChatMediaApi,
    PeerMessagesApi,
    ThreadNotesApi,
    ProjectCouncilApi,
    ProjectWorktreeApi,
    ProjectFilesApi,
    ProjectGitApi,
    ProjectChecksApi {}

/** The sidebar's projects, their groups and Scratchpad. */
export interface ProjectListApi {
  projects(): Promise<Project[]>;
  /** The ids of removed projects, whose threads stay for when they're added again. */
  removedProjects(): Promise<string[]>;
  addProject(): Promise<Project | null>;
  /** The Scratchpad project for a new chat: the unused one, or a fresh folder. */
  createScratch(): Promise<Project>;
  /** Threads in every Scratchpad folder, in one list for the sidebar. */
  scratchChats(): Promise<ChatSummary[]>;
  linkProject(id: string): Promise<Project>;
  /** The project's own icon as a data URL, or null to keep the folder icon. */
  projectIcon(id: string): Promise<string | null>;
  projectGroups(): Promise<string[]>;
  createProjectGroup(path: string): Promise<void>;
  renameProjectGroup(from: string, to: string): Promise<void>;
  removeProjectGroup(path: string): Promise<void>;
  /** Places a group before sibling `before`, or last among its siblings. */
  moveProjectGroup(path: string, before: string | null): Promise<void>;
  moveProject(id: string, folder: string, before: string | null): Promise<void>;
  renameProject(id: string, name: string): Promise<Project>;
  /** Takes the project out of Relay; its folder on disk is left alone. */
  removeProject(id: string): Promise<void>;
  /** Points a project whose folder moved at the folder chosen in a dialog; null when cancelled. */
  locateProject(id: string): Promise<Project | null>;
  saveProjectSettings(id: string, settings: ProjectSettings): Promise<Project>;
  addProjectLinks(id: string, links: LinkedFolder[]): Promise<Project>;
  /** Opens the project's folder in Finder. */
  revealProject(id: string): Promise<void>;
}

/** A project's threads: the list, the conversation and its turns. */
/** The thread carrying on a terminal session; `created` when it was just made. */
export interface ContinuedSession {
  chat: ChatSummary;
  created: boolean;
}

export interface ProjectChatApi {
  projectChats(id: string): Promise<ChatSummary[]>;
  createProjectChat(
    id: string,
    scope: ChatScope,
    workspace?: ChatWorkspace,
    /** The new worktree's branch, when the user named it. */
    branch?: string,
    /** Folders linked to it with `/add-dir` before it was made. */
    links?: LinkedFolder[],
    /** Where its worktree starts, when not off the checkout's commit. */
    start?: WorktreeStart,
    /** Named by a phone, which opens it before the answer; asked again, the same thread comes back. */
    threadId?: string,
  ): Promise<ChatSummary>;
  projectChat(id: string, known?: KnownMessages): Promise<ProjectChatPatch>;
  sendProjectChat(id: string, input: ProjectChatSend): Promise<void>;
  /** `steers`: send a steer the agent hasn't read yet right after the stop. */
  cancelProjectChat(id: string, options?: { steers?: boolean }): Promise<void>;
  respondProjectChat(
    id: string,
    requestId: string,
    response: AgentResponse,
  ): Promise<void>;
  answerProjectChatQuestion(
    id: string,
    messageId: string,
    itemId: string,
    response: AgentResponse,
  ): Promise<void>;
  setProjectChatQuestionDismissed(
    id: string,
    messageId: string,
    itemId: string,
    dismissed: boolean,
  ): Promise<void>;
  /** `move` puts the message at `index` in the queue. Scheduled messages take `remove` and `steer`, which sends them now. */
  projectChatQueueAction(
    id: string,
    action: "remove" | "steer" | "move",
    messageId: string,
    index?: number,
  ): Promise<void>;
  /** Left out, the agent and settings of the stopped answer's message carry on. */
  resumeProjectChat(id: string, settings?: ResumeSettings): Promise<void>;
  /** Claude also takes instructions for what the summary should keep. */
  compactProjectChat(
    id: string,
    parentId?: string | null,
    instructions?: string,
  ): Promise<void>;
  /**
   * Restarts the thread's agent on the same conversation, so it loads skills,
   * plugins and instructions changed since it started.
   */
  reloadProjectChatSession(id: string): Promise<void>;
  /** Runs the project's setup command again in the thread's worktree, in the row of setup run `messageId`. */
  rerunWorktreeSetup(id: string, messageId: string): Promise<void>;
  triageProjectChat(id: string, triage: ChatTriage): Promise<ChatSummary>;
  /** Removes the thread for good, a review's reviewers with it; the ids of the threads that went. See ThreadTriage.delete. */
  deleteProjectChat(id: string): Promise<string[]>;
  renameProjectChat(id: string, title: string): Promise<ChatSummary>;
  /** Replaces the folders linked to this thread alone; the agent hears of them on its next turn. */
  setProjectChatLinks(id: string, links: LinkedFolder[]): Promise<ChatSummary>;
  promoteProjectChatLink(
    id: string,
    path: string,
  ): Promise<{ project: Project; chat: ChatSummary }>;
  /** A thread another thread's agent started stands on its own from now on. */
  detachProjectChat(id: string): Promise<ChatSummary>;
  /** Every thread's agent starts, messages, stops and settles other threads without asking; off by default. */
  threadDriving(): Promise<boolean>;
  saveThreadDriving(enabled: boolean): Promise<boolean>;
  /** Driving was turned on or off, here or by an Always in any window. */
  onThreadDriving(callback: (enabled: boolean) => void): () => void;
  /** Marks the thread read up to `seenAt`, for the desktop and every phone. */
  markProjectChatSeen(id: string, seenAt: number): Promise<void>;
  /** A new thread holding the conversation up to this answer, or up to the latest finished one. */
  forkProjectChat(id: string, messageId?: string): Promise<ChatSummary>;
  /** Claude Code and Codex sessions run in a terminal in the project's folder, newest first. */
  terminalSessions(projectId: string): Promise<TerminalSession[]>;
  /** A thread carrying on a terminal session; the one that already does, if any. */
  continueTerminalSession(
    projectId: string,
    pick: TerminalSessionPick,
    workspace?: ChatWorkspace,
    branch?: string,
    links?: LinkedFolder[],
  ): Promise<ContinuedSession>;
  /** Opens the thread's Codex conversation in VS Code's Codex panel. */
  openThreadInVsCode(id: string): Promise<void>;
  /** Brings in what was written in VS Code on the thread's Codex conversation; how many messages came. */
  catchUpFromVsCode(id: string): Promise<number>;
  /** Installs Relay's tiny VS Code helper if needed and reloads this thread's VS Code window. */
  reloadVsCodeForThread(
    id: string,
  ): Promise<{ installed: boolean; lockReleased: boolean }>;
  /** Names the thread again from the whole conversation; replaces a name you typed too. */
  regenerateProjectChatTitle(id: string): Promise<ChatSummary>;
  projectCommands(
    id: string,
    provider: AgentProvider,
  ): Promise<ProviderCommand[]>;
  /** Sends Claude what stopped when Relay closed, or forgets it. */
  resolveStoppedWork(id: string, action: "resume" | "dismiss"): Promise<void>;
  /** Turns off resuming the answer a usage limit stopped once it lifts, or back on. */
  setLimitResume(id: string, on: boolean): Promise<void>;
  /** Stops a background task Claude left running, or cancels its wake-up. */
  stopProjectChatPending(id: string, pendingId: string): Promise<void>;
  /** The subagents Claude started in the thread's live sessions. */
  projectChatAgents(id: string): Promise<SubagentRun[]>;
  /** What fills the live session's window, counted or estimated; null without one. */
  projectChatContext(
    id: string,
    parentId?: string | null,
  ): Promise<ContextReport | null>;
  /** One agent's whole run; null once its session is gone. */
  projectChatAgent(id: string, agentId: string): Promise<SubagentDetail | null>;
  /** Stops one agent; Claude hears it was stopped. */
  stopProjectChatAgent(id: string, agentId: string): Promise<void>;
  /** One file as an agent turn left it, against how the turn found it. */
  projectTurnDiff(
    chatId: string,
    messageId: string,
    path: string,
  ): Promise<FilePair>;
  /**
   * Rolls a turn's files back, or redoes that rollback; all of them when
   * `paths` is null. Conflicts come back unwritten unless `force`.
   */
  rewindProjectTurn(
    chatId: string,
    messageId: string,
    paths: string[] | null,
    mode: "revert" | "redo",
    force: boolean,
  ): Promise<{ conflicts: string[] }>;
  /** Shows a file a turn changed in Finder; a null `messageId` means a worktree file. */
  revealProjectTurnFile(
    chatId: string,
    messageId: string | null,
    path: string,
  ): Promise<void>;
  /** Subscribing asks for every streaming answer whole, so the patches after it can be placed. */
  onProjectChat(callback: (push: ProjectChatPush) => void): () => void;
  /** A project's thread list, pushed whenever any of its threads reads differently. */
  onProjectChats(callback: (event: ProjectChatsEvent) => void): () => void;
  /** What a thread is news of: an answer that finished or failed, a thread that needs you. */
  onThreadNews(callback: (item: NewsItem) => void): () => void;
}

/** A thread's own worktree, and the ones its agent made. */
export interface ProjectWorktreeApi {
  projectWorktree(chatId: string): Promise<WorktreeStatus>;
  /** Whether deleting the thread would take its worktree's folder with it. */
  worktreeGoesOnDelete(chatId: string): Promise<boolean>;
  /** Whether `branch` can be made for a new thread's worktree. */
  worktreeBranch(projectId: string, branch: string): Promise<WorktreeBranch>;
  /** One file as the worktree has it, against where its branch forks. */
  projectWorktreeDiff(chatId: string, path: string): Promise<FilePair>;
  removeProjectWorktree(chatId: string): Promise<void>;
  /** What moving a checkout thread into its own worktree would take, or why it can't. */
  projectWorktreeMove(chatId: string): Promise<WorktreeMove>;
  moveProjectChatToWorktree(chatId: string): Promise<ChatSummary>;
  /** Moves a started thread to `branch`, wherever it's worked on: the project folder, the folder it's checked out in, or a worktree. */
  projectChatWorkOn(chatId: string, branch: string): Promise<ChatSummary>;
  revealProjectWorktree(chatId: string): Promise<void>;
  /** Opens a worktree the thread's agent made, by its path in `agentWorktrees`. */
  revealAgentWorktree(chatId: string, path: string): Promise<void>;
  /** Selects a worktree owned by this chat, or the project folder with null. */
  selectAgentWorktree(
    chatId: string,
    path: string | null,
  ): Promise<ChatSummary>;
  /** Whether the deleted worktree a thread has selected still has its branch to be made again from. */
  agentWorktreeRecreatable(chatId: string): Promise<boolean>;
  /** Makes that worktree again from its branch and keeps the thread in it. */
  recreateAgentWorktree(chatId: string): Promise<ChatSummary>;
}

export interface ProjectFilesApi extends OpenWithApi {
  projectFiles(where: string): Promise<string[]>;
  projectFile(where: string, path: string): Promise<LocalFile>;
  /** A bounded text excerpt for a file mention, without editor or Git metadata. */
  projectFilePreview(where: string, path: string): Promise<FilePreview>;
  /** One level of a folder from disk ("" is the root), ignored files included. */
  projectDirectory(where: string, dir: string): Promise<DirListing>;
  projectFileInfo(where: string, path: string): Promise<FileInfo>;
  /** An image file as a data URL. */
  projectImage(where: string, path: string): Promise<string>;
  /** Where the player streams a video file from. */
  projectVideo(where: string, path: string): Promise<string>;
  /** Where a file sits on disk, whether or not it's there now. */
  projectAbsolutePath(where: string, path: string): Promise<string>;
  createProjectEntry(
    where: string,
    path: string,
    kind: "file" | "dir",
  ): Promise<void>;
  renameProjectEntry(where: string, from: string, to: string): Promise<void>;
  /** Moves to the Trash, so it can be put back. */
  trashProjectEntry(where: string, path: string): Promise<void>;
  saveProjectFile(
    where: string,
    path: string,
    head: string,
    version: string,
    contents: string,
  ): Promise<{ version: string }>;
}

/** Changes, commits, branches and pull requests. */
export interface ProjectGitApi extends PartialCommitApi {
  projectWorkingTree(where: string): Promise<WorkingTree>;
  /**
   * The calling window now shows `where`'s working tree, or none: Relay says
   * when it may have changed (`relay:working-tree`). False where it can't,
   * and the window polls instead.
   */
  watchWorkingTree(where: string | null): Promise<boolean>;
  projectWorkingDiff(
    where: string,
    path: string,
    area: ChangeArea,
  ): Promise<FilePair>;
  /** A gitignored file an agent wrote, against how it was before the agent's first write. */
  projectIgnoredDiff(where: string, path: string): Promise<FilePair>;
  /** What a thread and the threads it started changed in other repositories, and which of its own folder's files the started ones changed. */
  threadElsewhere(chatId: string): Promise<ElsewhereChanges>;
  /**
   * The calling window now shows this thread's changes elsewhere, or none:
   * Relay says when they may read differently (`relay:elsewhere`). False
   * where it can't watch their repositories, and the window polls instead.
   */
  watchElsewhere(chatId: string | null): Promise<boolean>;
  /** A file changed in another repository, against its HEAD. */
  threadElsewhereDiff(
    chatId: string,
    root: string,
    path: string,
  ): Promise<FilePair>;
  /** Commits what the thread's agents changed in another repository; `revision` is the tree it was listed at. */
  threadElsewhereCommit(
    chatId: string,
    root: string,
    revision: string,
    message: string,
  ): Promise<ElsewhereChanges>;
  /** Takes gitignored files off the Changes list. */
  projectDismissIgnored(where: string, paths: string[]): Promise<WorkingTree>;
  projectGitAction(where: string, action: GitAction): Promise<WorkingTree>;
  /** A generated message for committing just these changed files. */
  /** `pick` overrides the project's saved one; null asks for the app's. */
  projectCommitMessage(
    where: string,
    paths: string[],
    pick?: HelperPick | null,
  ): Promise<string>;
  /** Merging the current branch into `base`, the default branch when omitted. */
  projectMergePlan(where: string, base?: string): Promise<MergePlan>;
  projectMergeBranch(where: string, input: MergeBranch): Promise<MergeResult>;
  projectDeleteBranch(where: string, name: string): Promise<void>;
  /** Merges `base` into the current branch; conflicts stay marked in its folder. */
  projectCatchUp(where: string, base: string): Promise<{ conflicts: string[] }>;
  /** Rebases the checkout's commits onto its upstream, if `head` is still where they end. */
  projectRebase(where: string, head: string): Promise<RebaseResult>;
  projectHistory(
    where: string,
    scope: HistoryScope,
    limit: number,
  ): Promise<CommitLog>;
  projectCommit(where: string, sha: string): Promise<CommitDetail>;
  /** One file as a commit left it, against its first parent. */
  projectCommitDiff(
    where: string,
    sha: string,
    path: string,
  ): Promise<FilePair>;
  projectBranches(id: string): Promise<BranchList>;
  /** Where each branch stands against the bases; slow on a big repository, so apart. */
  projectBranchCounts(id: string): Promise<BranchCounts>;
  /** Uncommitted changes on this local branch; null when it isn't checked out here. */
  projectBranchChanges(
    id: string,
    branch: string,
  ): Promise<BranchChanges | null>;
  projectChangeBranch(id: string, action: BranchAction): Promise<BranchList>;
  projectBranchPulls(where: string): Promise<BranchPull[]>;
  /** CI on the thread's branch (its worktree's, with `chatId`); null when there's none to show. */
  projectCiStatus(id: string, chatId?: string | null): Promise<CiStatus | null>;
  /** `where` is a workspace id: a thread's worktree opens its PR from its own branch. */
  projectPreparePull(where: string): Promise<PullRequestPlan>;
  projectCreatePull(
    where: string,
    input: CreatePullRequest,
  ): Promise<CreatedPullRequest>;
  projectPulls(
    id: string,
    state: "open" | "closed" | "all",
    page: number,
  ): Promise<Page<ProjectPull>>;
}

/** Type checks, symbols and blame on the working copy. */
export interface ProjectChecksApi extends BlameApi {
  localCheckInfo(where: string): Promise<ProjectCheckInfo>;
  localCheckState(
    where: string,
    head: string,
  ): Promise<ProjectCheckState | null>;
  /** `holder` identifies the window; windows on one folder share its checker. */
  startLocalChecks(
    where: string,
    head: string,
    target: string,
    holder: string,
    paused: boolean,
  ): Promise<ProjectCheckState>;
  stopLocalChecks(where: string, holder: string): Promise<void>;
  pauseLocalChecks(
    where: string,
    paused: boolean,
    holder: string,
  ): Promise<void>;
  updateLocalCheckBuffer(
    where: string,
    head: string,
    path: string,
    text: string | null,
  ): Promise<void>;
  inspectLocalSymbol(
    where: string,
    head: string,
    query: SymbolQuery,
  ): Promise<SymbolResult>;
}
