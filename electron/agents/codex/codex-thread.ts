import type { AgentOptions } from "../types";
import { projectInstructions, sideInstructions } from "../instructions";
import { renderPrompt } from "../../../shared/html-render";
import { codexModelArgs } from "../../../shared/settings";
import { WAIT_LIMIT_SECONDS } from "../../relay-mcp/tools";
import type { CodexConnection } from "./codex-connection";
import { codexGoals, type CodexGoalHold } from "./codex-goal";
import type { codexHelperSandbox } from "./codex-helper-sandbox";
import type { CodexPolicy } from "./codex-policy";
import {
  configReadSchema,
  threadReadNameSchema,
  threadStartedSchema,
  type CodexThreadStarted,
} from "./codex-schemas";
import { CodexRequestError, type CodexTransport } from "./codex-transport";

/** Where a Codex app server finds the token for Relay's tools. */
export const RELAY_TOKEN_ENV = "RELAY_MCP_TOKEN";

/** How `codex app-server` is started for a run; a one-off gets a sandbox of Relay's own. */
export function appServerArgs(
  options: AgentOptions,
  helper: Awaited<ReturnType<typeof codexHelperSandbox>> | undefined,
) {
  return [
    "app-server",
    ...(helper
      ? [
          "-c",
          `permissions.relay-one-off.filesystem={ ${Object.entries(
            helper.filesystem,
          )
            .map(
              ([path, access]) =>
                `${JSON.stringify(path)}=${JSON.stringify(access)}`,
            )
            .join(", ")} }`,
          "-c",
          "permissions.relay-one-off.network.enabled=false",
          "-c",
          'default_permissions="relay-one-off"',
        ]
      : []),
    ...codexModelArgs(options.choice).filter(
      (_, i, a) => !(a[i] === "--model" || a[i - 1] === "--model"),
    ),
    // `/review` runs on its own model setting unless told otherwise.
    ...(options.job.kind === "review" && options.choice.model
      ? ["-c", `review_model=${JSON.stringify(options.choice.model)}`]
      : []),
  ];
}

/**
 * A goal left active (Relay quit mid-goal) would start a turn the moment
 * the thread loads; it waits paused for /goal resume instead.
 */
async function pauseLeftoverGoal(
  transport: CodexTransport,
  threadId: string,
  goals: CodexGoalHold,
): Promise<void> {
  const leftover = codexGoals(transport, threadId);
  const goal = await leftover.get().catch(() => undefined);
  if (goal?.status === "active")
    goals.seen(await leftover.set({ status: "paused" }));
  else goals.goal = goal;
}

/** Codex turns down resuming or forking an archived thread. */
const archivedThread = (error: unknown) =>
  error instanceof CodexRequestError &&
  error.code === -32600 &&
  /^session [\w-]+ is archived\b/.test(error.errorMessage);

/**
 * Opens a thread that may be archived, as Relay archives a thread's along
 * with it: brought back first, since the run carries it on. When `rearchive`
 * is set (a fork from an archived thread), puts the source thread back in
 * the archive right after so a reply, side turn or fork never leaves it out.
 */
export async function openArchived<T>(
  transport: CodexTransport,
  threadId: string,
  open: () => Promise<T>,
  rearchive = false,
): Promise<T> {
  try {
    return await open();
  } catch (error) {
    if (!archivedThread(error)) throw error;
    await transport.request("thread/unarchive", { threadId });
    try {
      return await open();
    } finally {
      if (rearchive)
        await transport.request("thread/archive", { threadId }).catch(() => {});
    }
  }
}

/**
 * A copy of the session the run continues. A fork keeps the original's first
 * prompt as its preview, so the Codex app and VS Code would list the copy as
 * a twin of the original unless it gets a name of its own.
 */
async function forkThread(
  transport: CodexTransport,
  options: AgentOptions,
  fork: NonNullable<NonNullable<AgentOptions["session"]>["fork"]>,
  settings: object,
) {
  return openArchived(
    transport,
    fork.thread,
    () =>
      transport.call(
        "thread/fork",
        {
          threadId: fork.thread,
          // None: the whole thread, a turn still running included.
          ...(fork.at ? { lastTurnId: fork.at } : {}),
          excludeTurns: true,
          ...settings,
          ephemeral: !options.session,
        },
        threadStartedSchema,
      ),
    true,
  );
}

/** Resumes the run's session, forks the one it copies, or starts a new one. */
function threadCall(
  transport: CodexTransport,
  options: AgentOptions,
  settings: object,
) {
  const id = options.session?.id;
  const fork = options.session?.fork;
  const ephemeral = !options.session;
  if (id)
    return openArchived(transport, id, () =>
      transport.call(
        "thread/resume",
        { threadId: id, excludeTurns: true, ...settings, ephemeral },
        threadStartedSchema,
      ),
    );
  if (fork) return forkThread(transport, options, fork, settings);
  return transport.call(
    "thread/start",
    { ...settings, ephemeral },
    threadStartedSchema,
  );
}

/** What Codex currently calls `threadId`, or undefined if unavailable. */
async function readCodexThreadName(
  transport: CodexTransport,
  threadId: string,
) {
  const response = await transport
    .call(
      "thread/read",
      { threadId, includeTurns: false },
      threadReadNameSchema,
    )
    .catch(() => undefined);
  return response?.thread.name?.trim() || undefined;
}

/**
 * Names the thread for VS Code and the Codex app, which list it, once per
 * name its server hears. Only a label there: a Codex without names still
 * runs the turn. Preserves any name the user set directly in VS Code.
 */
async function nameThread(
  transport: CodexTransport,
  connection: CodexConnection,
  threadId: string,
  session: AgentOptions["session"],
  currentName?: string,
) {
  const name = session?.name;
  if (!name || connection.threadName === name) return;
  // On an existing thread, check whether Codex already has a name Relay didn't set.
  if (session.id) {
    const existing =
      currentName?.trim() || (await readCodexThreadName(transport, threadId));
    if (existing && existing !== session.named) {
      connection.threadName = name;
      return;
    }
  }
  const named = await transport
    .request("thread/name/set", { threadId, name })
    .then(
      () => true,
      () => false,
    );
  connection.threadName = name;
  if (named) await session?.onNamed?.(name);
}

/** The run's thread, started, resumed or forked, and named for VS Code. */
async function startThread(
  transport: CodexTransport,
  connection: CodexConnection,
  options: AgentOptions,
  settings: object,
) {
  const started = await threadCall(transport, options, settings);
  await nameThread(
    transport,
    connection,
    started.thread.id,
    options.session,
    started.thread.name ?? undefined,
  );
  return started;
}

/** The thread a server Relay kept already has, readied for this run. */
async function keptThread(
  transport: CodexTransport,
  connection: CodexConnection,
  kept: CodexThreadStarted,
  options: AgentOptions,
) {
  await nameThread(transport, connection, kept.thread.id, options.session);
  // A hosted server can predate this Relay build. Enable the tool in its
  // live process too, without closing the user's saved conversation.
  if (options.onQuestions)
    await transport.request("experimentalFeature/enablement/set", {
      enablement: { send_message_to_user_async: true },
    });
  return kept;
}

/**
 * The thread a run works on: the one its server already has, or one it
 * starts, resumes or forks with this run's settings. `policy` is left out
 * for a one-off, and `goals` when no goal keeps the run open.
 */
export async function openCodexThread(
  transport: CodexTransport,
  connection: CodexConnection,
  options: AgentOptions,
  policy: CodexPolicy | undefined,
  goals: CodexGoalHold | undefined,
): Promise<CodexThreadStarted> {
  const { job } = options;
  const kept = connection.started;
  if (kept) return keptThread(transport, connection, kept, options);
  await transport.request("initialize", {
    clientInfo: {
      name: "relay",
      title: "Relay",
      version: "0.1.0",
    },
    capabilities: { experimentalApi: true },
  });
  await transport.notify("initialized");
  options.signal.throwIfAborted();
  const configuration = await transport.call(
    "config/read",
    { includeLayers: false },
    configReadSchema,
  );
  // A thread gets the MCP servers and plugins the terminal's `codex` would
  // (computer use lives in them); one-offs and reviewers keep to none.
  const ownTools = !!policy && !options.readOnly;
  const mcpOverrides = ownTools
    ? {}
    : Object.fromEntries(
        Object.keys(configuration.config?.mcp_servers ?? {})
          .filter((name) => !(options.relayTools && name === "relay"))
          .map((name) => [`mcp_servers.${name}.enabled`, false]),
      );
  // Relay's own tools; a wait may hold its call for ten minutes.
  const relayServer = options.relayTools
    ? {
        "mcp_servers.relay.url": options.relayTools.url,
        "mcp_servers.relay.bearer_token_env_var": RELAY_TOKEN_ENV,
        "mcp_servers.relay.tool_timeout_sec": WAIT_LIMIT_SECONDS + 60,
        // Relay asks the user itself where it matters (starting threads);
        // left to Codex, its stricter modes turned every call down unasked.
        "mcp_servers.relay.default_tools_approval_mode": "approve",
      }
    : {};
  const instructions =
    job.kind === "helper"
      ? job.instructions
      : `${projectInstructions} ${job.kind === "side" ? sideInstructions : options.relayTools ? renderPrompt(options.relayTools.renders) : ""}`;
  if (goals && options.session?.id)
    await pauseLeftoverGoal(transport, options.session.id, goals);
  // A side check's fork repeats these exactly, or it misses the thread's cache.
  const settings = {
    cwd: options.cwd,
    model: options.choice.model || null,
    ...(policy
      ? {
          approvalPolicy: policy.approvalPolicy,
          sandbox: policy.sandbox,
          approvalsReviewer: policy.approvalsReviewer,
        }
      : {
          permissions: "relay-one-off",
          approvalPolicy: "never",
        }),
    developerInstructions: instructions,
    config: {
      // Searching the web is reading, so read-only threads keep it; their
      // shell stays off the network, like Claude's Bash allowlist.
      ...(policy ? {} : { web_search: "disabled" }),
      features: {
        apps: false,
        plugins: ownTools,
        // Relay's one-offs stay on their own; threads may hand work to subagents.
        multi_agent: !!policy,
        send_message_to_user_async: !!options.onQuestions,
      },
      ...mcpOverrides,
      ...relayServer,
    },
  };
  const started = await startThread(transport, connection, options, settings);
  if (policy) connection.threadSettings = settings;
  if (!policy && started.activePermissionProfile?.id !== "relay-one-off")
    throw new Error(
      "Your Codex CLI did not apply this session’s permissions. Update Codex CLI before asking here.",
    );
  connection.keep(started);
  return started;
}
