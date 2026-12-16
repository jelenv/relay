import { z } from "zod";
import { HostedChild } from "../../agent-host/child";
import { executableCommand } from "../../platform/executables";
import { stopProcessTree } from "../../platform/terminate";
import { withTimeout } from "../../util/timeout";
import { signedOutError } from "../errors";
import { HostedAgent } from "../hosted-agent";
import { HostedSessions, savedMeta } from "../hosted-sessions";
import { highestRequestId, replayLines } from "../hosted-replay";
import { withWorktreeEnv } from "../worktree-env";
import { hearCommands } from "./commands";
import { AcpConnection, AcpRequestError } from "./connection";
import { capsSchema, initialize, type AcpCaps } from "./initialize";
import type { AcpProfile, AcpProvider } from "./profiles";
import type { AgentOptions } from "../types";
import {
  AUTH_REQUIRED,
  sessionResultSchema,
  type AcpSessionState,
} from "./protocol";
import { keptRunSchema, type KeptRun } from "./steering";

/** A session's settings as the agent last reported them. */
export type AcpSettings = Pick<
  AcpSessionState,
  "configOptions" | "modes" | "models"
>;

/** What a hosted agent keeps for the next Relay: how it started, its session, the turn it was in. */
const metaSchema = z
  .object({
    provider: z.string(),
    accountKey: z.string().optional(),
    credentialsRevision: z.string().optional(),
    home: z.string().optional(),
    readOnly: z.boolean().optional(),
    relayUrl: z.string().optional(),
    caps: capsSchema.optional(),
    session: z
      .object({
        id: z.string(),
        settings: z.unknown().optional(),
        base: z.record(z.string(), z.string()).optional(),
        cost: z.number().optional(),
      })
      .optional(),
    run: keptRunSchema.optional(),
  })
  .loose();

const stopTimeout = 8000;

/** The workspace move stops the whole process tree itself. */
export const workspaceMoveStop = Symbol("workspace move");

/** One agent process and the one session it runs. */
export class AcpAgent extends HostedAgent<AcpConnection, KeptRun> {
  caps?: AcpCaps;
  /** A workspace move still needs confirmation that this agent's process tree stopped. */
  stoppingForMove = false;
  treeStop?: Promise<void>;
  /** Started for a Read only thread: with the profile's `readOnlyEnv`, without Relay's tools. */
  readOnly = false;
  /** Where its sessions reach Relay's tools, "" for nowhere; unknown for one a Relay before this kept. */
  relayUrl?: string;

  /**
   * `base`: the settings it opened with, which Default goes back to. `cost`:
   * what the session had cost at the agent's last report, which the next one
   * counts from; unknown for a session picked up again.
   */
  session?: {
    id: string;
    settings: AcpSettings;
    base?: Record<string, string>;
    cost?: number;
  };

  constructor(
    readonly profile: AcpProfile,
    connection: AcpConnection,
  ) {
    super(connection);
  }

  /** What the next Relay reads about this process; `run`, the turn it's in. */
  keep(run?: KeptRun) {
    this.connection.keep({
      provider: hostedName(this.profile),
      accountKey: this.profile.accountKey,
      credentialsRevision: this.profile.credentialsRevision,
      home: this.profile.home,
      readOnly: this.readOnly,
      relayUrl: this.relayUrl,
      caps: this.caps,
      session: this.session,
      run,
    } satisfies z.infer<typeof metaSchema>);
  }
}

const hostedName = (profile: AcpProfile) =>
  profile.hostedAs ?? profile.provider;
const hosted = new Map<AcpProvider, HostedSessions<AcpAgent>>();

function sessionsOf(profile: AcpProfile) {
  let sessions = hosted.get(profile.provider);
  if (!sessions) {
    sessions = new HostedSessions<AcpAgent>({
      provider: hostedName(profile),
      name: profile.name,
      kind: "process",
      close: (agent) => agent.close(),
    });
    hosted.set(profile.provider, sessions);
  }
  return sessions;
}

async function launch(
  profile: AcpProfile,
  key: string | undefined,
  cwd: string,
  env?: Record<string, string>,
) {
  const found = await profile.command();
  const line = executableCommand(found.command, found.args);
  const spec = {
    ...line,
    env: withWorktreeEnv(
      profile.environment ?? (process.env as Record<string, string>),
      {
        ...found.env,
        ...env,
      },
    ),
  };
  const child = await sessionsOf(profile).spawnGroup(
    key,
    { provider: hostedName(profile) },
    spec,
    cwd,
  );
  const connection = new AcpConnection(child, profile.name);
  connection.onUpdate = (update) => hearCommands(profile, update, { cwd });
  return connection;
}

/**
 * The process for a thread's session, started and initialized if it isn't
 * running. A thread's runs in the agent host; without a key it's a private
 * one that ends with its turn. A thread switched to or from Read only gets
 * a new one: its environment and MCP servers are fixed when it starts. So
 * does an idle one whose Relay tools changed, as an advisor Relay asks adds
 * one: a session it holds keeps the tools it opened with.
 */
export async function acquireAcpAgent(
  profile: AcpProfile,
  key: string | undefined,
  cwd: string,
  {
    env,
    readOnly = false,
    keepMode = false,
    relayUrl,
  }: {
    env?: Record<string, string>;
    readOnly?: boolean;
    /** The turn finds the process as it is: `readOnly` only starts a missing one. */
    keepMode?: boolean;
    /** Where the turn reaches Relay's tools, "" for nowhere. */
    relayUrl?: string;
  } = {},
): Promise<AcpAgent> {
  const sessions = sessionsOf(profile);
  if (key) await clearStoppedAgent(profile, key, keepMode);
  const previous = key ? sessions.get(key) : undefined;
  const otherAccount =
    !!previous &&
    (previous.profile.accountKey !== profile.accountKey ||
      previous.profile.credentialsRevision !== profile.credentialsRevision);
  const otherMode = !!previous && !keepMode && previous.readOnly !== readOnly;
  // Only an idle one: a turn can't change what the one it runs holds.
  const otherTools =
    !!previous?.caps?.http &&
    !previous.busy &&
    !keepMode &&
    previous.relayUrl !== undefined &&
    relayUrl !== undefined &&
    previous.relayUrl !== relayUrl;
  if (key && previous && (otherAccount || otherMode || otherTools)) {
    if (previous.busy)
      throw new Error(
        otherAccount
          ? "Stop the running answer before changing its account."
          : "Stop the running answer before changing its mode.",
      );
    await sessions.close(key);
  }
  return sessions.acquire(key, async () => {
    const agent = new AcpAgent(profile, await launch(profile, key, cwd, env));
    agent.readOnly = readOnly;
    agent.relayUrl = relayUrl;
    return agent.start(async (starting) => {
      starting.caps = await initialize(starting.connection, starting.profile);
    });
  });
}

/**
 * Runs `call`, reading the agent's "sign in first" as Relay's signed out. A
 * turn never signs in itself: a Google sign-in opens a browser.
 */
async function signedIn<T>(
  agent: AcpAgent,
  call: () => Promise<T>,
): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (!(error instanceof AcpRequestError && error.code === AUTH_REQUIRED))
      throw error;
    // Its process holds the refused credentials; a login made since needs a new one.
    agent.close();
    throw signedOutError(agent.profile.provider);
  }
}

export type McpServer = {
  type: "http";
  name: string;
  url: string;
  headers: { name: string; value: string }[];
};

/**
 * Puts the agent in session `id`: the one it runs, picked up again without
 * its history where the agent can, or loaded with it. Without an `id`, or
 * one it can't open, a new session. Says whether the history was lost.
 */
export async function openSession(
  agent: AcpAgent,
  options: { id?: string; cwd: string; mcpServers: McpServer[] },
): Promise<{ id: string; lost: boolean }> {
  const { connection } = agent;
  const { id, cwd, mcpServers } = options;
  if (id && agent.session?.id === id) return { id, lost: false };
  const state = (raw: unknown) => sessionResultSchema.parse(raw ?? {});
  const take = (sessionId: string, found: AcpSessionState, cost?: number) => {
    agent.session = {
      id: sessionId,
      settings: {
        configOptions: found.configOptions,
        modes: found.modes,
        models: found.models,
      },
      cost,
    };
    // Now that the session exists, wire the agent into the update handler
    // so config_option_update events refresh its settings (and models).
    connection.onUpdate = (update) =>
      hearCommands(agent.profile, update, { agent, cwd });
    agent.keep();
  };
  if (id && (agent.caps?.resume || agent.caps?.load)) {
    const method = agent.caps.resume ? "session/resume" : "session/load";
    try {
      // A load replays the history as updates; nobody listens yet, so they go nowhere.
      const found = state(
        await signedIn(agent, () =>
          connection.request(method, { sessionId: id, cwd, mcpServers }),
        ),
      );
      take(id, found);
      return { id, lost: false };
    } catch (error) {
      if (!(error instanceof AcpRequestError)) throw error;
    }
  }
  const found = state(
    await signedIn(agent, () =>
      connection.request("session/new", { cwd, mcpServers }),
    ),
  );
  if (!found.sessionId)
    throw new Error(`${agent.profile.name} didn't name its new session.`);
  take(found.sessionId, found, 0);
  return { id: found.sessionId, lost: !!id };
}

/** Waits for the process itself, so its native tools can't act after a workspace move. */
function stopAcpProcess(agent: AcpAgent): Promise<void> {
  const { child } = agent.connection;
  if (child instanceof HostedChild) return child.hosted.stopTree(stopTimeout);
  return stopProcessTree(child, { waitForExit: true });
}

function needsNewHost(agent?: AcpAgent) {
  const child = agent?.connection.child;
  return child instanceof HostedChild && !child.hosted.canStopTree;
}

function processExited(agent: AcpAgent) {
  const { child } = agent.connection;
  return child.exitCode !== null || !!child.signalCode;
}

async function clearStoppedAgent(
  profile: AcpProfile,
  key: string,
  keepMode: boolean,
) {
  const sessions = sessionsOf(profile);
  const agent = sessions.get(key);
  if (agent?.stoppingForMove) {
    // The move failed. A new turn in the original folder can replace a
    // dead process, but must still wait for a live one to stop.
    if (processExited(agent) && !agent.treeStop) await sessions.close(key);
    else await closeAcpSession(profile, key, true);
    return;
  }
  if (
    profile.provider === "antigravity" &&
    !keepMode &&
    !agent?.busy &&
    needsNewHost(agent)
  )
    await sessions.close(key);
}

export function assertAcpCanMove(profile: AcpProfile, keys: readonly string[]) {
  const sessions = sessionsOf(profile);
  if (keys.some((key) => needsNewHost(sessions.get(key))))
    throw new Error(
      `An earlier Relay is still hosting ${profile.name} in this thread. Let this answer finish and send another message before moving.`,
    );
}

/** Cancels a running turn when a workspace move aborted it without killing its process. */
export function cancelAcpTurn(profile: AcpProfile, key: string) {
  const agent = sessionsOf(profile).get(key);
  if (agent && !agent.closed && agent.session?.id)
    agent.connection.notify("session/cancel", { sessionId: agent.session.id });
}

export async function closeAcpSession(
  profile: AcpProfile,
  key: string,
  waitForExit?: boolean,
) {
  const sessions = sessionsOf(profile);
  const agent = sessions.get(key);
  if (agent && waitForExit) {
    agent.stoppingForMove = true;
    agent.treeStop ??= stopAcpProcess(agent).catch((error) => {
      agent.treeStop = undefined;
      throw error;
    });
    try {
      await withTimeout(
        agent.treeStop,
        stopTimeout,
        `${profile.name} did not stop in time for the workspace move.`,
      );
      agent.stoppingForMove = false;
    } catch (error) {
      // A process that had already exited can't confirm its tree stopped, so
      // this move is refused; drop the dead entry so later moves aren't stuck on it.
      if (processExited(agent) && !agent.treeStop) await sessions.close(key);
      throw error;
    }
  }
  if (agent?.stoppingForMove && agent.treeStop)
    await withTimeout(agent.treeStop, stopTimeout, "").catch(() => {});
  await sessions.close(key);
}

export function detachAcp(profile: AcpProfile) {
  sessionsOf(profile).detach();
}

export function disposeAcp(profile: AcpProfile) {
  sessionsOf(profile).dispose();
}

/**
 * Picking up a turn the agent runs gives it nothing new, and a compaction only
 * summarizes the conversation the process holds, refused any tool at the turn.
 * Neither should restart the thread's process for its mode.
 */
const turnKeepsMode = (options: AgentOptions) =>
  options.job.kind === "adopt" || options.job.kind === "compact";

/**
 * The agent process a turn runs in. A Read only thread's starts with the
 * profile's read-only environment; switching mode starts another.
 */
export async function acquireTurnAgent(
  profile: AcpProfile,
  options: AgentOptions,
  key: string | undefined,
) {
  const readOnly = options.readOnly
    ? await profile.readOnlyEnv?.(options.cwd)
    : undefined;
  if (readOnly?.warning)
    options.onCommentary?.(`${profile.provider}-read-only`, readOnly.warning);
  return acquireAcpAgent(profile, key, options.cwd, {
    env: { ...options.env, ...readOnly?.env },
    readOnly: !!options.readOnly,
    keepMode: turnKeepsMode(options),
    relayUrl: options.relayTools?.url ?? "",
  });
}

/**
 * Takes back the processes the agent host kept running while Relay
 * restarted. One in a turn waits, holding what it said meanwhile, for an
 * `adopt` turn.
 */
export function reattachAcp(
  profile: AcpProfile,
  owns: (key: string) => boolean,
) {
  return sessionsOf(profile).reattach(owns, (found) => {
    const meta = savedMeta(found, metaSchema);
    if (!meta?.caps || meta.provider !== hostedName(profile)) return;
    // An earlier Relay's compaction can't be adopted as one answer. Its saved
    // chat still names the original session.
    if (profile.provider === "antigravity" && meta.run?.compaction) return;
    const { info } = found;
    if (profile.provider === "antigravity" && found.draining && !info.open)
      return;
    const child = new HostedChild(found.attachProcess(), (entries) => {
      connection.continueAfter(
        Math.max(meta.run?.id ?? 0, highestRequestId(entries)),
      );
      return replayLines(entries, info.split, meta.run?.takenUp?.after);
    });
    const connection = new AcpConnection(child, profile.name);
    const agent = new AcpAgent(
      {
        ...profile,
        accountKey: meta.accountKey,
        credentialsRevision: meta.credentialsRevision,
        home: meta.home,
      },
      connection,
    );
    agent.caps = meta.caps;
    agent.readOnly = !!meta.readOnly;
    agent.relayUrl = meta.relayUrl;
    if (meta.session)
      agent.session = {
        id: meta.session.id,
        settings:
          sessionResultSchema.safeParse(meta.session.settings ?? {}).data ?? {},
        base: meta.session.base,
        cost: meta.session.cost,
      };
    connection.onUpdate = (update) =>
      hearCommands(agent.profile, update, { agent });
    agent.inflight = meta.run;
    if (!info.open) child.release();
    return agent;
  });
}
