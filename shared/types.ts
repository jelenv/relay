import type { AutoCompact } from "./context-usage";
import type { BlameQuery, LineBlame } from "./blame";
import type { MemesApi } from "./memes";
import type { ExtensionRef, ThemeSearchPage, VsCodeTheme } from "./open-vsx";
import type { ProjectApi } from "./projects";
import type { PullReadinessApi } from "./pull-readiness";
import type { DevOpsApi } from "./devops";
import type { ClockifyApi } from "./clockify";
import type { PluginsApi } from "./plugins";
import type { TaskApi } from "./tasks";
import type { ProcessesApi } from "./processes";
import type { ScheduleApi } from "./schedules";
import type { TerminalApi } from "./terminals";
import type { PreviewApi } from "./preview";
import type { DevicesApi } from "./devices";
import type { ProjectSearchApi } from "./project-search";
import type { PoppedWindowApi, ThreadWindowsApi } from "./thread-windows";
import type { EditorWindowsApi } from "./editor-windows";
import type { ClipboardApi } from "./clipboard";
import type { WorkingTreeApi } from "./working-tree";
import type { LanguageServersApi } from "./language-servers";
import type { LocalHistoryApi } from "./local-history";
import type { AISettings, ClaudeModel, CodexModel } from "./settings";
import type { ProviderUsage } from "./provider-usage";
import type { AgentProvider, UsageProvider } from "./agents";
import type { ReleaseNote, UpdateState } from "./updates";
import type { DictationEngine, DictationState } from "./dictation";
import type {
  ReadAloudEvent,
  ReadAloudSettings,
  ReadAloudState,
} from "./read-aloud";
import type { AgentVersions } from "./agent-updates";
import type { RegistryAgentsState, RegistryListing } from "./acp-registry";
import type {
  SourceControlKind,
  SourceControlProvider,
  TeaSetup,
} from "./source-control";
import type { LineQuestion } from "./questions";
import type { WatchScope } from "./watch";
import type { RenderMode } from "./html-render";
import type { SoundsApi } from "./sounds";
import type { TrackpadApi } from "./trackpad";
import type {
  ProjectCheckInfo,
  ProjectCheckState,
  SymbolQuery,
  SymbolResult,
} from "./checks";
import type { TriageState } from "./triage";
import type { PhoneRemoteApi } from "./remote";
import type { AgentAccountsApi } from "./agent-accounts-api";
import type { ComputersApi } from "./computers-api";
import type { SharedDraftsApi } from "./drafts";
import type { ColabGpuApi } from "./colab-gpu";

interface User {
  id: number;
  login: string;
  full_name?: string;
}

export interface Account {
  id: string;
  server: string;
  user: User;
  persistent: boolean;
}

export interface Repo {
  owner: string;
  name: string;
  /** The host, e.g. `https://github.com`; absent in older saves, which meant the Gitea account's server. */
  server?: string;
}

export interface PullRef extends Repo {
  number: number;
}

export interface Issue {
  id: number;
  number: number;
  title: string;
  body: string;
  state: string;
  html_url: string;
  updated_at: string;
  user: User;
  /** `server` is set where it isn't the Gitea account's, i.e. GitHub. */
  repository: {
    name: string;
    owner: string;
    full_name: string;
    server?: string;
  };
  labels: { id: number; name: string; color: string }[];
  comments: number;
  pull_request?: { merged: boolean };
}

interface Branch {
  ref: string;
  sha: string;
  repo: {
    owner: User;
    name: string;
    full_name: string;
    clone_url: string;
  } | null;
}

export interface Pull extends PullRef {
  id: number;
  title: string;
  body: string;
  state: string;
  draft: boolean;
  merged: boolean;
  html_url: string;
  head: Branch;
  base: Branch;
  merge_base: string;
  user: User;
  additions: number;
  deletions: number;
  changed_files: number;
  updated_at: string;
  labels: Issue["labels"];
  comments: number;
}

type Counts = "additions" | "deletions" | "changed_files";
/** A PR in a repository's list, which may not say how much it changes. */
export type PullListing = Omit<Pull, Counts> & Partial<Pick<Pull, Counts>>;

/** A project's pull request as its list shows it: the pull, with the fields an issue search carries. */
export type ProjectPull = PullListing & {
  repository: Issue["repository"];
  pull_request: { merged: boolean };
};

export interface ChangedFile {
  filename: string;
  previous_filename?: string;
  /** A submodule's commit pointer, which has no contents to read. */
  submodule?: boolean;
  status: string;
  additions: number;
  deletions: number;
  changes: number;
}

export interface Review {
  id: number;
  body: string;
  state: string;
  user: User;
  submitted_at: string;
  commit_id: string;
  /** Absent when the host doesn't count them, as GitHub doesn't. */
  comments_count?: number;
  dismissed?: boolean;
  stale?: boolean;
}

export interface ReviewComment {
  id: number;
  body: string;
  path: string;
  position: number;
  original_position: number;
  commit_id: string;
  user: User;
  created_at: string;
  html_url: string;
  pull_request_review_id: number;
  resolver?: User | null;
}

export interface Discussion {
  id: number;
  body: string;
  user: User;
  created_at: string;
  html_url: string;
}

export type Side = "additions" | "deletions";

export interface Draft {
  id: string;
  path: string;
  line: number;
  side: Side;
  body: string;
  revision: string;
  createdAt: string;
}

export interface LineMark {
  id: string;
  path: string;
  start: number;
  end: number;
  side: Side;
  revision: string;
}

export interface Progress {
  reviewBody?: string;
  read: Record<string, string>;
  drafts: Draft[];
  marks: LineMark[];
}

export interface Page<T> {
  items: T[];
  nextPage: number | null;
  total?: number;
}

export interface FilePair {
  old: { name: string; contents: string; cacheKey: string } | null;
  next: { name: string; contents: string; cacheKey: string } | null;
  binary: boolean;
  /** Data URLs for a binary change to an image; null where the side is absent. */
  images?: { old: string | null; next: string | null };
  /** relay-media addresses for a binary change to a video; null where the side is absent. */
  videos?: { old: string | null; next: string | null };
}

export interface LocalFolder {
  path: string;
  branch: string;
  head: string;
  dirty: boolean;
  remoteMatches: boolean;
}

export type SidebarView = "threads" | "activity";

/** A checkout of Relay's own repository that `npm run dev` can run Relay from. */
export interface DevCheckout {
  path: string;
  branch?: string;
  main: boolean;
  /** Why Relay can't run from it, when it can't. */
  problem?: string;
}

export interface DevSwitchState {
  /** The checkout this Relay runs from. */
  running: string;
  checkouts: DevCheckout[];
}

export interface Bootstrap {
  account: Account | null;
  /** Gitea is on in Settings → Integrations; off, nothing offers it. */
  gitea: boolean;
  platform: string;
  loginRestore: "idle" | "unlocking" | "failed";
  savedServer?: string;
  /** Last sidebar view, kept in app data so it survives updates. */
  sidebarView?: SidebarView;
  pendingUrl?: string;
  /** A project `relay <folder>` opened before the window could show it. */
  pendingProject?: string;
  workspace: WorkspaceState;
}

export interface WorkspaceState {
  pull: PullRef | null;
  file: string | null;
  filter: "review_requested" | "assigned" | "created" | "all";
  query: string;
  state: "open" | "closed" | "all";
}

export const emptyWorkspace = (): WorkspaceState => ({
  pull: null,
  file: null,
  filter: "review_requested",
  query: "",
  state: "open",
});

export interface LocalFile {
  path: string;
  branch: string;
  head: string;
  contents: string;
  original?: string; // undefined: the committed version isn't text, nothing to compare with
  version: string;
}

export interface Api
  extends
    WorkingTreeApi,
    LocalHistoryApi,
    ThreadWindowsApi,
    PoppedWindowApi,
    ClipboardApi,
    SoundsApi,
    MemesApi,
    TrackpadApi,
    EditorWindowsApi,
    LanguageServersApi,
    ProjectApi,
    DevOpsApi,
    PluginsApi,
    ClockifyApi,
    TaskApi,
    ProcessesApi,
    ScheduleApi,
    TerminalApi,
    PreviewApi,
    DevicesApi,
    ProjectSearchApi,
    PhoneRemoteApi,
    PullReadinessApi,
    ComputersApi,
    AgentAccountsApi,
    SharedDraftsApi,
    ColabGpuApi {
  inspectSymbol(
    ref: PullRef,
    head: string,
    query: SymbolQuery,
  ): Promise<SymbolResult>;
  projectCheckInfo(ref: PullRef): Promise<ProjectCheckInfo | null>;
  projectCheckState(
    ref: PullRef,
    head: string,
  ): Promise<ProjectCheckState | null>;
  startProjectChecks(
    ref: PullRef,
    head: string,
    targetId: string,
    holder: string,
    paused: boolean,
  ): Promise<ProjectCheckState>;
  stopProjectChecks(ref: PullRef, holder: string): Promise<void>;
  pauseProjectChecks(
    ref: PullRef,
    paused: boolean,
    holder: string,
  ): Promise<void>;
  updateCheckBuffer(
    ref: PullRef,
    head: string,
    path: string,
    text: string | null,
  ): Promise<void>;
  triageState(
    ref: PullRef,
    head: string,
    base: string,
  ): Promise<TriageState | null>;
  startTriage(ref: PullRef, head: string, base: string): Promise<TriageState>;
  cancelTriage(ref: PullRef, head: string, base: string): Promise<void>;
  groupPaths(
    ref: PullRef,
    head: string,
    base: string,
    id: string,
  ): Promise<string[]>;
  aiSettings(): Promise<AISettings>;
  saveAISettings(settings: AISettings): Promise<AISettings>;
  smartProjectNames(): Promise<boolean>;
  saveSmartProjectNames(enabled: boolean): Promise<boolean>;
  /** The problem report, looked at afresh: the system, the log and the `gh` login. */
  openBugReport(): Promise<import("./bug-report").BugReportPreview>;
  saveBugReport(
    draftId: string,
    fields: import("./bug-report").BugReportFields,
  ): Promise<import("./bug-report").BugReportPreview>;
  /** Has the draft's agent tidy up its description; nothing else goes to the agent. */
  writeBugReport(): Promise<import("./bug-report").BugReportPreview>;
  /** Puts back the title and description the last tidy-up replaced. */
  undoBugReportTidy(): Promise<import("./bug-report").BugReportPreview>;
  /** An edited screenshot as a flattened PNG; `replacing` swaps it for that one. */
  addBugReportScreenshot(
    draftId: string,
    name: string,
    png: Uint8Array,
    replacing?: string,
  ): Promise<import("./bug-report").BugReportPreview>;
  removeBugReportScreenshot(
    id: string,
  ): Promise<import("./bug-report").BugReportPreview>;
  bugReportScreenshot(id: string): Promise<Uint8Array>;
  /**
   * Posts what the preview with `digest` showed, and nothing else; without a
   * `gh` login, opens GitHub's own form with it instead.
   */
  sendBugReport(digest: string): Promise<import("./bug-report").BugReportSent>;
  /** Writes the report, the whole log and the screenshots to a folder; its path. */
  saveBugReportFiles(): Promise<string>;
  /** Opens the sent issue, with the files that still need adding in a tray to drag. */
  openBugReportIssue(): Promise<void>;
  /** Records Relay's performance for `seconds`; resolves once it's in the report. */
  recordBugReportPerformance(
    seconds: number,
  ): Promise<import("./bug-report").BugReportPreview>;
  /** Ends a recording early, keeping what it caught. */
  stopBugReportRecording(): Promise<void>;
  /** The report once the recording under way is saved; for a page that didn't start it. */
  bugReportRecordingDone(): Promise<import("./bug-report").BugReportPreview>;
  removeBugReportRecording(): Promise<import("./bug-report").BugReportPreview>;
  /** Floats the files that go in by hand again, to drag into GitHub. */
  offerBugReportFiles(): Promise<void>;
  /** The drag tray's own page: its files, a drag, and closing it. */
  dragTrayFiles(): Promise<import("./bug-report").DragTrayFile[]>;
  dragTrayFile(id: string): Promise<void>;
  closeDragTray(): Promise<void>;
  discardBugReport(): Promise<import("./bug-report").BugReportPreview>;
  /** Whether a menu or crash prompt asked for the report page since last asked. */
  takeBugReportWanted(): Promise<boolean>;
  /** The last run's crash, while the footer offers to report it. */
  crashReportOffer(): Promise<import("./bug-report").CrashOffer | null>;
  /** Starts a report about that crash and shows the page. */
  reportCrash(): Promise<void>;
  dismissCrashReport(): Promise<void>;
  onBugReport(callback: () => void): () => void;
  onWorkingTree(callback: (where: string) => void): () => void;
  onElsewhere(callback: (chatId: string) => void): () => void;
  /** Plugged in, Relay keeps the computer from idling to sleep; on battery only while it has work or a paired device. */
  keepAwake(): Promise<boolean>;
  saveKeepAwake(enabled: boolean): Promise<boolean>;
  /** Tell relaycode.io once a day that this copy is in use, with no ID; on by default. */
  usagePing(): Promise<boolean>;
  saveUsagePing(enabled: boolean): Promise<boolean>;
  /** Flag what I'd miss in Claude threads: off (the default), the main thread, or with its subagents. */
  watchThreads(): Promise<WatchScope>;
  saveWatchThreads(scope: WatchScope): Promise<WatchScope>;
  /** Draft the message you'd likely send next once a Claude or Codex turn ends; off by default. */
  composerPredictions(): Promise<boolean>;
  saveComposerPredictions(enabled: boolean): Promise<boolean>;
  /** When agents show pages in answers: on their own (the default), only when asked, or never. */
  renderMode(): Promise<RenderMode>;
  saveRenderMode(mode: RenderMode): Promise<RenderMode>;
  /** Days without activity before a thread settles by itself; null never. */
  autoSettleDays(): Promise<number | null>;
  saveAutoSettleDays(days: number | null): Promise<number | null>;
  /** Days after a thread settles before its worktree is removed; null never. */
  worktreeCleanupDays(): Promise<number | null>;
  saveWorktreeCleanupDays(days: number | null): Promise<number | null>;
  saveSidebarView(view: SidebarView): Promise<void>;
  /** The agent last picked for a new thread, here or on the phone; null before either has. */
  newThreadAgent(): Promise<AgentProvider | null>;
  saveNewThreadAgent(provider: AgentProvider): Promise<void>;
  /** Each agent's model a new thread starts on, here or on the phone. */
  newThreadModels(): Promise<import("./new-thread-models").NewThreadModels>;
  saveNewThreadModel(
    provider: AgentProvider,
    model: import("./new-thread-models").NewThreadModel,
  ): Promise<void>;
  /** The access a new thread starts on, here or on the phone; null before any send or pick. */
  newThreadRuntimeMode(): Promise<import("./agent-modes").RuntimeMode | null>;
  saveNewThreadRuntimeMode(
    mode: import("./agent-modes").RuntimeMode,
  ): Promise<void>;
  /** `force` skips the cached reading, for an explicit refresh; `account` is the usual sign-in when left out. */
  providerUsage(
    provider: UsageProvider,
    force?: boolean,
    account?: string,
  ): Promise<ProviderUsage>;
  /**
   * Spends one of a Codex account's saved resets, `creditId` or the next one
   * Codex picks. Retrying the same attempt sends the same `attempt` id, so it
   * can't spend two.
   */
  redeemCodexReset(
    account: string,
    creditId: string | null,
    attempt: string,
  ): Promise<import("./provider-usage").CodexResetResult>;
  /** What the agents used, as this computer counted it; see shared/usage. */
  usageSummary(
    range: import("./usage").UsageRange,
  ): Promise<import("./usage").UsageSummary>;
  /** Saves the usage share card through a save dialog; null when cancelled. */
  saveUsageImage(pngDataUrl: string, name: string): Promise<string | null>;
  /** A page an answer showed, as a picture on the clipboard or in a file; the file's path, null when cancelled or copied. */
  exportRenderImage(
    target: import("./html-render").RenderTarget,
    shot: import("./html-render").RenderShot,
  ): Promise<string | null>;
  /** A page an answer showed, saved as HTML in the theme it shows in; null when cancelled. */
  saveRenderHtml(
    target: import("./html-render").RenderTarget,
  ): Promise<string | null>;
  /**
   * An agent's models; Codex's and Claude's carry their own extra fields.
   * With `computerId`, as that paired computer's copy lists them.
   */
  agentModels<P extends import("./agents").AgentProvider>(
    provider: P,
    computerId?: string,
  ): Promise<
    P extends "codex"
      ? CodexModel[]
      : P extends "claude"
        ? ClaudeModel[]
        : import("./agents").AgentModel[]
  >;
  /** Inspects configuration for new sessions on this computer, or a paired one. Never returns credentials. */
  agentTools(
    projectId: string | null,
    provider: import("./agents").AgentProvider,
    computerId?: string,
  ): Promise<import("./agent-tools").AgentTools>;
  /**
   * Has the agent list its models afresh, restarting it where that takes
   * a restart. Refuses while threads run on it, naming them, unless
   * `stopRunning` says to stop them; they resume once it is back. With
   * `computerId`, that paired computer's copy and threads.
   */
  reloadAgentModels(
    provider: import("./agents").AgentProvider,
    stopRunning: boolean,
    computerId?: string,
  ): Promise<{ running: { id: string; title: string }[] }>;
  /** What an agent runs in this project where a thread leaves the model on Default. */
  agentDefaults(
    projectId: string,
    provider: import("./agents").AgentProvider,
  ): Promise<import("./agents").AgentDefaults | null>;
  askAboutLines(ref: PullRef, question: LineQuestion): Promise<void>;
  bootstrap(): Promise<Bootstrap>;
  /** Who Relay reviews as on a host: the `gh` or `az` login, or the Gitea account; null without one. */
  hostAccount(server: string): Promise<Account | null>;
  /**
   * The servers the Pull requests page gathers PRs from: GitHub, the Gitea
   * account's, and each Azure DevOps organization a project or the work
   * items plugin is on, or that `linked` names (a PR link, the PR left open).
   */
  pullServers(linked: string[]): Promise<string[]>;
  retryLoginRestore(): Promise<void>;
  cancelLoginRestore(): Promise<void>;
  saveWorkspace(workspace: WorkspaceState): Promise<void>;
  connect(server: string, token: string): Promise<Account>;
  disconnect(): Promise<void>;
  search(
    filter: WorkspaceState["filter"],
    q: string,
    state: WorkspaceState["state"],
    page: number,
    /** The host to search; the Gitea account's when absent. */
    server?: string,
  ): Promise<Page<Issue>>;
  pull(ref: PullRef): Promise<Pull>;
  /** CI on the pull request's head branch; null when its host reports none. */
  files(ref: PullRef, page: number): Promise<Page<ChangedFile>>;
  blame(ref: PullRef, query: BlameQuery): Promise<LineBlame>;
  contents(
    ref: PullRef,
    file: ChangedFile,
    head: string,
    base: string,
  ): Promise<FilePair>;
  /** Paths changed between two commits, or null when Gitea can't say. */
  changedBetween(
    ref: PullRef,
    from: string,
    to: string,
  ): Promise<string[] | null>;
  reviews(ref: PullRef, page: number): Promise<Page<Review>>;
  reviewComments(ref: PullRef, id: number): Promise<ReviewComment[]>;
  discussion(ref: PullRef, page: number): Promise<Page<Discussion>>;
  progress(ref: PullRef): Promise<Progress>;
  saveProgress(ref: PullRef, progress: Progress): Promise<void>;
  submitReview(
    ref: PullRef,
    head: string,
    event: "COMMENT" | "APPROVED" | "REQUEST_CHANGES",
    body: string,
    drafts: Draft[],
  ): Promise<Review>;
  resolveComment(ref: PullRef, id: number, resolved: boolean): Promise<void>;
  reply(ref: PullRef, id: number, body: string): Promise<void>;
  comment(ref: PullRef, body: string): Promise<void>;
  folder(ref: Repo): Promise<LocalFolder | null>;
  linkFolder(ref: Repo): Promise<LocalFolder | null>;
  readLocalFile(ref: PullRef, head: string, path: string): Promise<LocalFile>;
  saveLocalFile(
    ref: PullRef,
    head: string,
    path: string,
    version: string,
    contents: string,
  ): Promise<{ version: string }>;
  /** Where a dropped file sits on disk; empty when no file is behind it. */
  pathForFile(file: File): string;
  launchCodex(
    ref: PullRef,
    head: string,
    path: string,
    line: number,
    side: Side,
    comment: string,
  ): Promise<void>;
  openExternal(url: string): Promise<void>;
  updateState(): Promise<UpdateState>;
  /** Looks for a newer release now; rejects with the reason when it can't tell. */
  checkForUpdates(): Promise<UpdateState>;
  downloadUpdate(): Promise<UpdateState>;
  /** Quits and hands over to the new version, which starts by itself. */
  installUpdate(): Promise<UpdateState>;
  /** Every published release's notes, newest first. */
  releaseNotes(): Promise<ReleaseNote[]>;
  onUpdate(callback: (state: UpdateState) => void): () => void;
  /** Under `npm run dev`, the main process's bundles this run is behind on, by name. */
  devBuildState(): Promise<string[]>;
  /** Quits so `npm run dev` writes the new bundles and starts Relay again. */
  restartDevBuild(): Promise<void>;
  onDevBuild(callback: (stale: string[]) => void): () => void;
  /** Under the `npm run dev` supervisor, the checkouts Relay can run from; null otherwise. */
  devSwitchState(): Promise<DevSwitchState | null>;
  /** Stops this Relay and starts the one in the checkout at `path`, on the same data. */
  devSwitch(path: string): Promise<void>;
  dictationState(): Promise<DictationState>;
  /** Picks Parakeet or, on macOS 26 and later, the system's own speech engine. */
  setDictationEngine(engine: DictationEngine): Promise<DictationState>;
  downloadDictationModel(): Promise<DictationState>;
  cancelDictationDownload(): Promise<void>;
  removeDictationModel(): Promise<DictationState>;
  /** Asks the system for the microphone where it needs asking; false when refused. */
  dictationMicrophone(): Promise<boolean>;
  /**
   * Posts a port to the speech engine to the page as a "relay:dictation-port"
   * window message; false when the model isn't downloaded.
   */
  connectDictation(): Promise<boolean>;
  /** Starts loading the model so the first words don't wait for it. */
  warmDictation(): Promise<void>;
  onDictationState(callback: (state: DictationState) => void): () => void;
  readAloudState(): Promise<ReadAloudState>;
  saveReadAloudSettings(settings: ReadAloudSettings): Promise<ReadAloudState>;
  downloadReadAloudEngine(engine: string): Promise<ReadAloudState>;
  cancelReadAloudDownload(engine: string): Promise<void>;
  removeReadAloudEngine(engine: string): Promise<ReadAloudState>;
  /**
   * Reads an answer's markdown aloud; its audio comes as `onReadAloud` events
   * under `id`, ending with "end". Ends any reading already going.
   */
  readAloud(id: number, markdown: string): Promise<void>;
  stopReadAloud(id: number): Promise<void>;
  onReadAloudState(callback: (state: ReadAloudState) => void): () => void;
  onReadAloud(callback: (event: ReadAloudEvent) => void): () => void;
  /**
   * The agent CLIs as last checked, and whether newer ones are out; with
   * `computerId`, that paired computer's.
   */
  agentVersions(computerId?: string): Promise<AgentVersions>;
  /** Looks again now, asking the registries afresh. */
  checkAgentVersions(computerId?: string): Promise<AgentVersions>;
  /**
   * Whether the agent's CLI is signed in, here or with `computerId` on that
   * paired computer; null when it can't tell (Claude and Codex only).
   */
  agentSignedIn(
    provider: import("./agents").AgentProvider,
    computerId?: string,
  ): Promise<boolean | null>;
  /** Whether Relay looks for newer agent releases on its own and offers them under the sidebar. */
  agentUpdateChecks(): Promise<boolean>;
  saveAgentUpdateChecks(enabled: boolean): Promise<boolean>;
  /** When Relay compacts big conversations unasked; see AutoCompact. */
  autoCompact(): Promise<AutoCompact>;
  saveAutoCompact(value: AutoCompact): Promise<AutoCompact>;
  onAutoCompact(callback: (value: AutoCompact) => void): () => void;
  /** settings.json as Relay last read it, answered at once so a window starts with it. */
  settingsFileAtStart(): import("./settings-file").SettingsFileState;
  /** Whether this computer can blur the desktop behind the window (macOS, Windows 11). */
  frostAvailable: boolean;
  /** Puts each value in settings.json, or removes its key; what the file holds then. */
  updateSettingsFile(
    edits: import("./settings-file").SettingsEdit[],
  ): Promise<import("./settings-file").SettingsFileState>;
  /** Opens settings.json in the app that edits it, making it first if need be. */
  openSettingsFile(): Promise<void>;
  revealSettingsFile(): Promise<void>;
  /** settings.json changed outside this window: a script, an editor or another window. */
  onSettingsFile(
    callback: (state: import("./settings-file").SettingsFileState) => void,
  ): () => void;
  /** Updates an agent's CLI with whatever installed it. */
  updateAgent(provider: AgentProvider): Promise<AgentVersions>;
  /**
   * Starts installing a missing agent CLI (or updating one) without waiting
   * for it, here or with `computerId` on that paired computer; `agentVersions`
   * follows it.
   */
  installAgent(
    provider: AgentProvider,
    computerId?: string,
  ): Promise<AgentVersions>;
  /**
   * Links an agent's CLI if it says its version: the program at `path`, or
   * one chosen in a file dialog when it's left out. Null if cancelled.
   */
  linkAgent(
    provider: AgentProvider,
    path?: string,
  ): Promise<AgentVersions | null>;
  /** Forgets the linked CLI and finds one again. */
  unlinkAgent(provider: AgentProvider): Promise<AgentVersions>;
  /** The source control hosts with their tools, versions and sign-ins, looked up now. */
  sourceControl(): Promise<SourceControlProvider[]>;
  setSourceControlEnabled(
    kind: SourceControlKind,
    enabled: boolean,
  ): Promise<SourceControlProvider[]>;
  /**
   * Links a host's CLI (`gh`, `tea`, `az`) if it says it is one: the program at
   * `path`, or one chosen in a file dialog when it's left out. Null if cancelled.
   */
  linkSourceControlCli(
    kind: SourceControlKind,
    path?: string,
  ): Promise<SourceControlProvider[] | null>;
  /** Forgets the linked CLI and finds one again. */
  unlinkSourceControlCli(
    kind: SourceControlKind,
  ): Promise<SourceControlProvider[]>;
  /** The `tea` CLI and the servers it is logged in to. */
  teaSetup(): Promise<TeaSetup>;
  /** Signs in to Gitea with the token `tea` holds for one of its logins. */
  connectWithTea(login: string): Promise<Account>;
  /**
   * Signs an agent with no login command in through the browser: Cursor,
   * downloading its SDK first if needed, or Antigravity.
   */
  signInAgent(provider: AgentProvider): Promise<AgentVersions>;
  /** OpenCode 2's provider connections. Returned metadata contains no credentials. */
  openCodeAuthProviders(directory?: string): Promise<import("./opencode-auth").OpenCodeAuthProvider[]>;
  openCodeAuth(input: import("./opencode-auth").OpenCodeAuthRequest): Promise<import("./opencode-auth").OpenCodeAuthResult>;
  signOutAgent(provider: AgentProvider): Promise<AgentVersions>;
  onAgentVersions(callback: (state: AgentVersions) => void): () => void;
  /** Every agent the ACP registry lists, as this machine would get it; `fresh` asks again. */
  registryListing(fresh?: boolean): Promise<RegistryListing[]>;
  /** The agents installed from the ACP registry. */
  registryAgents(): Promise<RegistryAgentsState>;
  /** Installs, or updates to the registry's version of, the agent with registry id `id`. */
  installRegistryAgent(id: string): Promise<RegistryAgentsState>;
  /** Stops its sessions and deletes what Relay downloaded for it. */
  removeRegistryAgent(id: string): Promise<RegistryAgentsState>;
  onRegistryAgents(callback: (state: RegistryAgentsState) => void): () => void;
  onAgentAccounts(
    callback: (state: import("./agent-accounts").AgentAccountsState) => void,
  ): () => void;
  /** Syncs native chrome and the dock icon with the in-app theme. */
  applyAppearance(appearance: {
    mode: "system" | "light" | "dark";
    background: string;
    /** Frosted glass: a clear window over macOS vibrancy. */
    glass: boolean;
    icon: string;
  }): Promise<void>;
  /** Colours Linux's native window controls; see lib/titlebar-tint.ts. */
  tintTitleBar(colors: { color: string; symbolColor: string }): Promise<void>;
  /** Zooms the window to the interface size, on top of the user's own zoom. */
  setInterfaceScale(scale: number): Promise<void>;
  /** Keys for the View menu's items that Settings changed, as accelerators. */
  setMenuShortcuts(menu: Record<string, string[]>): Promise<void>;
  /** Lets menu keys through to the page while Settings records a shortcut. */
  ignoreMenuShortcuts(ignore: boolean): Promise<void>;
  /**
   * A page of colour-theme extensions on Open VSX from `offset`; an empty
   * query lists popular ones.
   */
  searchThemes(query: string, offset?: number): Promise<ThemeSearchPage>;
  /** The colour themes an Open VSX extension contributes. */
  fetchThemes(extension: ExtensionRef): Promise<VsCodeTheme[]>;
  /** Threads needing attention, shown on the app icon; 0 clears it. */
  setBadge(count: number): Promise<void>;
  /** The Windows caption buttons, which the renderer draws itself. */
  windowControl(action: "minimize" | "toggleMaximize" | "close"): Promise<void>;
  isMaximized(): Promise<boolean>;
  /**
   * The main window narrows further while its projects sidebar is hidden.
   * `toggled`: the user showed it, so a window too narrow for it widens.
   */
  setSidebarShown(shown: boolean, toggled: boolean): Promise<void>;
  onMaximized(callback: (maximized: boolean) => void): () => void;
  onFullScreen(callback: (fullScreen: boolean) => void): () => void;
  parseUrl(url: string): Promise<PullRef>;
  onOpenUrl(callback: (url: string) => void): () => void;
  /** A project to show: `relay <folder>` or a folder dropped on Relay. */
  onOpenProject(callback: (id: string) => void): () => void;
  /** Saves a paste too big for a message as the draft's nth paste file; its path. */
  savePaste(text: string, n: number): Promise<string>;
}

/** Request/response methods; the `on…` members subscribe to main-process events. */
/** What the page asks the main process for; the rest the preload answers itself. */
export type ApiMethod = Exclude<
  keyof Api,
  `on${string}` | "pathForFile" | "settingsFileAtStart" | "frostAvailable"
>;

export const emptyProgress = (): Progress => ({
  read: {},
  drafts: [],
  marks: [],
});

export const revisionOf = (p: Pull) => `${p.merge_base}:${p.head.sha}`;
