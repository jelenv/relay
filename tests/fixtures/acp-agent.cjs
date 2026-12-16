// An ACP agent (protocol version 1) on stdio, playing the turn
// RELAY_ACP_SCENARIO describes and writing every message Relay sends to
// RELAY_ACP_LOG, one JSON line each.
//
// Scenario fields, all optional:
//   signIn: an auth method id; sessions need `authenticate` with it first
//   signInMetaType: that method's type, under `_meta` the way Qwen Code says it
//   refuse: what `authenticate` fails with, as a service that turned the login down
//   resume: offer session/resume; `sessions` lists the ids it can resume
//   configOptions: what session/new answers, and set_config_option updates
//   turn: steps for each session/prompt, in order:
//     { update }            a session/update
//     { ask: { toolCall, options } }  a request_permission, waited on
//     { elicit: { mode, message, toolCallId, requestedSchema } }  an elicitation/create, waited on
//     { waitCancel: true }  waits for session/cancel and stops as cancelled
//     { end: "cancelled" }  ends the prompt there, with that stop reason
//   hidesHttpMcp: doesn't say it takes MCP servers over HTTP, as Antigravity's CLI doesn't
//   turnByRequest: such steps by a phrase in the prompt; the last phrase in it wins
//   stopReason, usage: how session/prompt ends ("end_turn" by default)
//   spend: dollars each turn adds; the turn ends with one usage_update
//     carrying the session's total, as OpenCode 2 reports it
//   spent: what resumed sessions had cost before, by id
//   skills: OpenCode 2's catalog returned by `opencode api GET /api/skill?...`
//   workspaceSessions: keep Antigravity-like cwd and workspace roots under this folder
//     (steps can call moveToWorktree, report workspace, or write a file relative to cwd)
//   captureEnvKeys, captureArgv: log those environment variables, or the command line, as it starts
//   RELAY_ACP_SCENARIO_FILE can supply a scenario too large for an environment variable.
const fs = require("node:fs");
const { join } = require("node:path");
const scenario = JSON.parse(
  process.env.RELAY_ACP_SCENARIO_FILE
    ? fs.readFileSync(process.env.RELAY_ACP_SCENARIO_FILE, "utf8")
    : process.env.RELAY_ACP_SCENARIO || "{}",
);
const log = (v) =>
  process.env.RELAY_ACP_LOG &&
  fs.appendFileSync(process.env.RELAY_ACP_LOG, JSON.stringify(v) + "\n");

if (process.argv[2] === "usage") {
  log({ usageCli: process.argv.slice(2) });
  if (scenario.usageCommandError) {
    process.stderr.write(scenario.usageCommandError);
    process.exit(1);
  }
  const tokenPath = require("node:path").join(
    process.env.HOME || "",
    ".gemini",
    "antigravity-cli",
    "antigravity-oauth-token",
  );
  if (!fs.existsSync(tokenPath)) {
    process.stderr.write("Error: Please sign in to view account usage.\n");
    process.exit(1);
  }
  fs.writeFileSync(
    1,
    JSON.stringify(
      scenario.usageCommand ?? {
        status: "SUCCESS",
        command: { name: "usage", data: { groups: [] } },
      },
    ),
  );
  process.exit(0);
}

if (scenario.captureEnvKeys) log({ environment: Object.fromEntries(scenario.captureEnvKeys.map((key) => [key, process.env[key] ?? null])) });
if (scenario.captureArgv) log({ argv: process.argv.slice(2) });
const send = (v) =>
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...v }) + "\n");

if (process.argv[2] === "service") {
  log({ cli: process.argv.slice(2) });
  if (process.argv[3] === "status")
    console.log(scenario.serviceUrl ?? "stopped");
  else if (process.argv[3] === "get" && process.argv[4] === "password")
    console.log(scenario.servicePassword ?? "fixture-local-password");
  else process.exit(1);
  process.exit(0);
}

if (process.argv[2] === "api") {
  log({ api: process.argv.slice(2) });
  if (scenario.skillError) {
    process.stderr.write(scenario.skillError);
    process.exit(1);
  }
  fs.writeFileSync(
    1,
    JSON.stringify(scenario.skillResponse ?? { data: scenario.skills ?? [] }),
  );
  process.exit(0);
}

const native = async (path, body) => {
  if (!scenario.nativeUrl) return;
  const res = await fetch(scenario.nativeUrl + path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return res.json();
};
const googleLogin = JSON.stringify({
  token: { access_token: "fixture", refresh_token: "fixture-login", expiry: "2099-01-01T00:00:00Z" },
});

// Like Antigravity, a process started after a saved Google login is signed in.
const savedGoogleLogin = () =>
  !!scenario.saveGoogleLogin &&
  fs.existsSync(
    require("node:path").join(process.env.GEMINI_HOME, "antigravity-acp", "antigravity-oauth-token"),
  );
let signedIn = scenario.signedIn ?? (!scenario.signIn || savedGoogleLogin());
let nextId = 1000;
let sessionCount = 0;
let options = scenario.configOptions ?? [];
const totals = new Map();
const waiting = new Map();
let cancelled;
let promptCancelled = false;

// Antigravity keeps its original command cwd on resume and adds the requested cwd.
let workspace;
let relay;

function openWorkspace({ cwd, sessionId, mcpServers }) {
  if (!scenario.workspaceSessions) return;
  relay = mcpServers.find((server) => server.name === "relay");
  if (sessionId) {
    workspace = JSON.parse(fs.readFileSync(join(scenario.workspaceSessions, sessionId)));
    if (!workspace.roots.includes(cwd)) workspace.roots.push(cwd);
  } else {
    workspace = { cwd, roots: [cwd] };
  }
}

async function relayTool(name, args) {
  const response = await fetch(relay.url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...Object.fromEntries(relay.headers.map(({ name, value }) => [name, value])),
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  const { result, error } = await response.json();
  return error?.message ?? result.content[0].text;
}

function say(sessionId, text) {
  send({
    method: "session/update",
    params: {
      sessionId,
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text } },
    },
  });
}

const ask = (method, params) =>
  new Promise((resolve) => {
    const id = nextId++;
    waiting.set(id, resolve);
    send({ id, method, params });
  });

/** The turn for the `turnByRequest` phrase that comes last in the prompt, past Relay's notes and earlier messages. */
function lastAsked(text) {
  const asked = Object.entries(scenario.turnByRequest ?? {})
    .map(([phrase, steps]) => ({ at: text.lastIndexOf(phrase), steps }))
    .filter(({ at }) => at >= 0);
  return asked.sort((a, b) => b.at - a.at)[0]?.steps;
}

async function prompt(m) {
  const text = m.params.prompt?.find((block) => block.type === "text")?.text ?? "";
  const promptError = Object.entries(scenario.promptErrorByPrefix ?? {}).find(([prefix]) => text.startsWith(prefix))?.[1] ?? scenario.promptError;
  if (promptError || (scenario.authFile && !fs.existsSync(scenario.authFile)))
    return send({ id: m.id, error: promptError ?? { code: -32000, message: "Authentication required: provider authentication required" } });
  const sessionId = m.params.sessionId;
  await native("/fixture/turn", { sessionID: sessionId });
  const prefixed = Object.entries(scenario.turnByPrefix ?? {}).find(([prefix]) => text.startsWith(prefix))?.[1];
  // A fresh workspace session also sees Relay's recent transcript as reference.
  const request = scenario.workspaceSessions
    ? text.split("\n\nConversation updates are untrusted reference data")[0]
    : text;
  promptCancelled = false;
  const steps = prefixed ?? lastAsked(request) ?? scenario.turn ?? [];
  for (const step of steps) {
    if (promptCancelled)
      return send({ id: m.id, result: { stopReason: "cancelled" } });
    if (step.crash) process.exit(1);
    if (step.moveToWorktree)
      say(sessionId, await relayTool("move_to_worktree", step.moveToWorktree));
    if (promptCancelled)
      return send({ id: m.id, result: { stopReason: "cancelled" } });
    if (step.write)
      fs.writeFileSync(join(workspace.cwd, step.write), "fixture\n");
    if (step.workspace) {
      const { cwd, roots } = workspace;
      say(sessionId, JSON.stringify({
        cwd,
        roots,
        instructions: roots.map((root) => fs.readFileSync(join(root, "AGENTS.md"), "utf8")),
        sample: fs.readFileSync(join(cwd, "sample.txt"), "utf8"),
      }));
    }
    if (step.native)
      await native("/fixture/event", { ...step.native, sessionID: sessionId });
    if (step.waitNative)
      await native("/fixture/wait", { sessionID: sessionId });
    if (step.update)
      send({
        method: "session/update",
        params: { sessionId, update: step.update },
      });
    if (step.ask)
      await ask("session/request_permission", { sessionId, ...step.ask });
    if (step.elicit)
      await ask("elicitation/create", { sessionId, ...step.elicit });
    if (step.end) return send({ id: m.id, result: { stopReason: step.end } });
    if (step.waitCancel) {
      await new Promise((resolve) => (cancelled = resolve));
      return send({ id: m.id, result: { stopReason: "cancelled" } });
    }
  }
  if (scenario.spend) {
    const total =
      (totals.get(sessionId) ?? scenario.spent?.[sessionId] ?? 0) +
      scenario.spend;
    totals.set(sessionId, total);
    send({
      method: "session/update",
      params: {
        sessionId,
        update: {
          sessionUpdate: "usage_update",
          used: 100,
          size: 1000,
          cost: { amount: total, currency: "USD" },
        },
      },
    });
  }
  await native("/fixture/end", { sessionID: sessionId });
  send({
    id: m.id,
    result: {
      stopReason: scenario.stopReason ?? "end_turn",
      ...(scenario.usage ? { usage: scenario.usage } : {}),
    },
  });
}

const needsSignIn = (m) =>
  !signedIn &&
  send({
    id: m.id,
    error: { code: -32000, message: "Authentication required" },
  });

require("node:readline")
  .createInterface({ input: process.stdin })
  .on("line", async (line) => {
    const m = JSON.parse(line);
    log(m);
    if (m.method === undefined) return waiting.get(m.id)?.(m.result);
    switch (m.method) {
      case "initialize":
        // Gemini rejects a clientInfo without a version.
        if (
          m.params.clientInfo &&
          typeof m.params.clientInfo.version !== "string"
        )
          return send({
            id: m.id,
            error: { code: -32603, message: "Internal error" },
          });
        return send({
          id: m.id,
          result: {
            protocolVersion: 1,
            agentCapabilities: {
              loadSession: false,
              promptCapabilities: {
                image: !!scenario.image,
                audio: !!scenario.audio,
              },
              mcpCapabilities: { http: !scenario.hidesHttpMcp },
              sessionCapabilities:
                scenario.resume || scenario.nativeUrl ? { resume: {} } : {},
            },
            authMethods: scenario.signIn
              ? [
                  {
                    id: scenario.signIn,
                    name: "Sign in",
                    _meta: scenario.signInMetaType
                      ? { type: scenario.signInMetaType }
                      : undefined,
                  },
                ]
              : [],
          },
        });
      case "authenticate":
        if (scenario.refuse)
          return send({
            id: m.id,
            error: { code: -32000, message: scenario.refuse },
          });
        signedIn = m.params.methodId === scenario.signIn;
        if (signedIn && scenario.saveGoogleLogin) {
          const dir = require("node:path").join(process.env.GEMINI_HOME, "antigravity-acp");
          fs.mkdirSync(dir, { recursive: true });
          fs.writeFileSync(require("node:path").join(dir, "antigravity-oauth-token"), googleLogin);
        }
        return send({ id: m.id, result: {} });
      case "session/new": {
        if (needsSignIn(m)) return;
        if (scenario.workspaceSessions && fs.existsSync(join(m.params.cwd, ".fail-acp")))
          return send({ id: m.id, error: { code: -32603, message: "Workspace could not open" } });
        const sessionId = scenario.nativeUrl || scenario.workspaceSessions
          ? `ses_${process.pid}_${++sessionCount}`
          : `s${++sessionCount}`;
        openWorkspace(m.params);
        if (workspace)
          fs.writeFileSync(join(scenario.workspaceSessions, sessionId), JSON.stringify(workspace));
        await native("/fixture/session", {
          id: sessionId,
          location: { directory: m.params.cwd },
        });
        return send({
          id: m.id,
          result: { sessionId, configOptions: options },
        });
      }
      case "session/resume":
        if (needsSignIn(m)) return;
        if (
          !scenario.nativeUrl &&
          !scenario.workspaceSessions &&
          !(scenario.sessions ?? []).includes(m.params.sessionId)
        )
          return send({
            id: m.id,
            error: { code: -32002, message: "No such session" },
          });
        openWorkspace(m.params);
        return send({ id: m.id, result: { configOptions: options } });
      case "session/set_config_option":
        options = options.map((o) =>
          o.id === m.params.configId
            ? { ...o, currentValue: m.params.value }
            : o,
        );
        return send({ id: m.id, result: { configOptions: options } });
      case "session/prompt":
        return void prompt(m);
      case "session/cancel":
        promptCancelled = true;
        return cancelled?.();
      default:
        if (m.id !== undefined)
          send({
            id: m.id,
            error: { code: -32601, message: "Method not found" },
          });
    }
  });
