import { dialog } from "electron";
import {
  COLAB_G4_BURN_RATE,
  colabGpuStartOptions,
  colabIdleMinutesSchema,
  colabSignInRequest,
  isColabBilling,
} from "../../shared/colab-gpu";
import { agentRuntime } from "../agents";
import {
  colabGpuRuntime,
  colabInstallCli,
  colabSetupStatus,
  colabSignIn,
  colabSignOut,
} from "../agents/colab";
import { registerQuitGuard } from "../app/quit";
import { takes, type ApiContext, type Handlers } from "./context";

let quitGuardRegistered = false;

async function reloadOpenCodeModels(): Promise<string | undefined> {
  const opencode = agentRuntime("opencode");
  try {
    // OpenCode reloads its shared service for all projects; the session key is unused.
    await opencode.reloadSession?.("");
    return undefined;
  } catch {
    // OpenCode may be mid-turn or not started yet; drop Relay's cached catalog anyway.
    await opencode.reloadModels?.(async () => {}).catch(() => {});
    return "Added to opencode.json; reload OpenCode models if it doesn't show up yet.";
  }
}

async function confirmColabQuit(): Promise<"allow" | "cancel"> {
  const state = colabGpuRuntime.state();
  if (!isColabBilling(state)) return "allow";

  const session = "session" in state && state.session ? state.session : "glm53";
  const startedAt =
    state.status === "starting" ||
    state.status === "running" ||
    state.status === "tunnel-dropped"
      ? state.startedAt
      : undefined;
  const burned = startedAt
    ? ` (~${(((Date.now() - startedAt) / 3_600_000) * COLAB_G4_BURN_RATE).toFixed(2)} CU used so far)`
    : "";

  let choice: { response: number };
  try {
    choice = await dialog.showMessageBox({
      type: "warning",
      title: "Google Colab G4 still billing",
      message: "Stop Google Colab G4 before quitting?",
      detail: `Session ${session} is still running on Google Colab and billing ${COLAB_G4_BURN_RATE.toFixed(2)} CU/hr${burned}. Closing Relay without stopping it leaves the GPU running.`,
      buttons: ["Stop VM & Quit", "Leave Running & Quit", "Cancel"],
      defaultId: 0,
      cancelId: 2,
    });
  } catch {
    // Headless mode has no native dialog; do not block daemon shutdown.
    return "allow";
  }

  if (choice.response === 2) return "cancel";
  if (choice.response === 0) {
    await colabGpuRuntime.stop().catch(() => {});
  }
  return "allow";
}

/** Google Colab CLI setup, OAuth sign-in, and managed G4 GPU runtime for OpenCode Labs. */
export function colabHandlers(ctx: ApiContext) {
  colabGpuRuntime.setOpenCodeReload(reloadOpenCodeModels);
  colabGpuRuntime.subscribe((state) => {
    ctx.window.send("relay:colab-gpu", state);
  });
  if (!quitGuardRegistered) {
    quitGuardRegistered = true;
    registerQuitGuard(confirmColabQuit);
  }

  return {
    colabSetupStatus: takes([], () => colabSetupStatus()),
    colabInstallCli: takes([], () => colabInstallCli()),
    colabSignIn: takes([colabSignInRequest], (input) => colabSignIn(input)),
    colabSignOut: takes([], () => colabSignOut()),
    colabGpuState: takes([], () => colabGpuRuntime.state()),
    colabStartGpu: takes([colabGpuStartOptions], (options) =>
      colabGpuRuntime.start(options),
    ),
    colabStopGpu: takes([], () => colabGpuRuntime.stop()),
    colabReconnectTunnel: takes([], () => colabGpuRuntime.reconnectTunnel()),
    colabSetIdleStop: takes([colabIdleMinutesSchema], (minutes) =>
      colabGpuRuntime.setIdleStop(minutes),
    ),
  } satisfies Handlers;
}
