import {
  COLAB_TIERS,
  colabOpenCodeModelId,
  DEFAULT_COLAB_IDLE_MINUTES,
  DEFAULT_COLAB_PORT,
  DEFAULT_COLAB_SESSION,
  type ColabBootPhase,
  type ColabContext,
  type ColabGpuStartOptions,
  type ColabGpuState,
  type ColabIdleMinutes,
  type ColabTier,
} from "../../../shared/colab-gpu";
import { runExecutable } from "../../platform/executables";
import { findColabCli } from "./cli";
import {
  registerColabInOpenCode,
  unregisterColabFromOpenCode,
} from "./opencode-config";
import {
  cleanCliText,
  ensureG4Session,
  NO_SESSION_PATTERN,
  runRemoteProvision,
} from "./provision";
import {
  ensureColabSshKey,
  openColabTunnel,
  type TunnelHandle,
} from "./tunnel";

const MAX_LOG_LINES = 80;
const STOP_TIMEOUT_MS = 30_000;

type StateListener = (state: ColabGpuState) => void;
/** Reloads OpenCode after opencode.json changes; returns a user-facing note if reload was deferred. */
export type OpenCodeReloadHook = () => Promise<string | undefined>;

interface ActiveRunMeta {
  session: string;
  tier: ColabTier;
  context: ColabContext;
  idleStopMinutes: ColabIdleMinutes;
  port: number;
  modelName: string;
  openCodeModelId: string;
  startedAt: number;
}

function idleDurationMs(minutes: ColabIdleMinutes): number {
  const unit = Number(process.env.COLAB_IDLE_MS_PER_MINUTE || "60000");
  return minutes * (unit > 0 ? unit : 60_000);
}

/** Manages a single Google Colab G4 session, remote Maya provisioning, and its SSH tunnel. */
export class ColabGpuRuntime {
  private current: ColabGpuState = { status: "idle" };
  private logs: string[] = [];
  private listeners = new Set<StateListener>();
  private reloadOpenCode?: OpenCodeReloadHook;
  private abortController?: AbortController;
  private tunnel?: TunnelHandle;
  private meta?: ActiveRunMeta;
  private billingLikely = false;
  private activeJob?: Promise<void>;
  private activeTurns = 0;
  private idleTimer?: ReturnType<typeof setTimeout>;
  private idleStopAt?: number;

  setOpenCodeReload(hook: OpenCodeReloadHook) {
    this.reloadOpenCode = hook;
  }

  state(): ColabGpuState {
    return this.current;
  }

  subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** Marks an active OpenCode turn on Colab G4 so idle auto-stop never fires mid-answer. */
  beginTurn() {
    this.activeTurns += 1;
    this.clearIdleTimer();
    this.refreshIdleFields();
  }

  /** Resumes the idle auto-stop countdown once active Colab turns finish. */
  endTurn() {
    this.activeTurns = Math.max(0, this.activeTurns - 1);
    if (this.activeTurns === 0) this.scheduleIdleStop();
  }

  /** Updates the idle auto-stop setting on a live or starting session. */
  setIdleStop(minutes: ColabIdleMinutes): ColabGpuState {
    if (!this.meta) return this.current;
    this.meta = { ...this.meta, idleStopMinutes: minutes };
    if (
      this.current.status === "running" ||
      this.current.status === "tunnel-dropped"
    ) {
      this.scheduleIdleStop();
    } else if (this.current.status === "starting") {
      this.emit({ ...this.current, idleStopMinutes: minutes });
    }
    return this.current;
  }

  private emit(next: ColabGpuState) {
    this.current = next;
    for (const listener of this.listeners) listener(next);
  }

  private clearIdleTimer() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
    }
    this.idleStopAt = undefined;
  }

  private refreshIdleFields() {
    if (!this.meta) return;
    if (
      this.current.status === "running" ||
      this.current.status === "tunnel-dropped"
    ) {
      this.emit({
        ...this.current,
        idleStopMinutes: this.meta.idleStopMinutes,
        idleStopAt: this.idleStopAt,
      });
    }
  }

  private scheduleIdleStop() {
    this.clearIdleTimer();
    if (!this.meta || this.meta.idleStopMinutes === 0 || this.activeTurns > 0) {
      this.refreshIdleFields();
      return;
    }
    if (
      this.current.status !== "running" &&
      this.current.status !== "tunnel-dropped"
    ) {
      return;
    }
    const ms = idleDurationMs(this.meta.idleStopMinutes);
    this.idleStopAt = Date.now() + ms;
    this.idleTimer = setTimeout(() => {
      if (this.activeTurns > 0 || !this.meta) return;
      this.appendLog(
        `[colab] Idle for ${this.meta.idleStopMinutes}min — auto-stopping G4 session to end billing.`,
      );
      void this.stop();
    }, ms);
    this.refreshIdleFields();
  }

  private appendLog(line: string) {
    const trimmed = line.trimEnd();
    if (!trimmed) return;
    this.logs = [...this.logs, trimmed].slice(-MAX_LOG_LINES);
    if (
      this.current.status === "starting" ||
      this.current.status === "running" ||
      this.current.status === "tunnel-dropped" ||
      this.current.status === "stopping"
    ) {
      this.emit({ ...this.current, logs: this.logs });
    }
  }

  private setPhase(phase: ColabBootPhase, stepLabel: string) {
    if (!this.meta) return;
    this.emit({
      status: "starting",
      ...this.meta,
      phase,
      stepLabel,
      logs: this.logs,
    });
  }

  async start(options: ColabGpuStartOptions): Promise<ColabGpuState> {
    if (
      this.current.status === "starting" ||
      this.current.status === "running" ||
      this.current.status === "stopping"
    ) {
      return this.current;
    }

    const cliPath = await findColabCli();
    if (!cliPath) {
      throw new Error(
        "google-colab-cli is not installed. Install it first in Labs.",
      );
    }

    const tierInfo = COLAB_TIERS[options.tier];
    const meta: ActiveRunMeta = {
      session: options.session ?? DEFAULT_COLAB_SESSION,
      tier: options.tier,
      context: options.context,
      idleStopMinutes: options.idleStopMinutes ?? DEFAULT_COLAB_IDLE_MINUTES,
      port: options.port ?? DEFAULT_COLAB_PORT,
      modelName: tierInfo.modelName,
      openCodeModelId: colabOpenCodeModelId(tierInfo.modelName),
      startedAt: Date.now(),
    };
    this.meta = meta;
    this.logs = [];
    this.billingLikely = false;
    this.clearIdleTimer();
    await this.tunnel?.stop();
    this.tunnel = undefined;

    const controller = new AbortController();
    this.abortController = controller;
    this.setPhase("allocating", "Checking Colab G4 session…");

    const job = this.runStartSequence(cliPath, meta, controller.signal);
    this.activeJob = job;
    void job.finally(() => {
      if (this.activeJob === job) this.activeJob = undefined;
    });
    return this.current;
  }

  private async runStartSequence(
    cliPath: string,
    meta: ActiveRunMeta,
    signal: AbortSignal,
  ): Promise<void> {
    const cb = {
      onPhase: (phase: ColabBootPhase, label: string) =>
        this.setPhase(phase, label),
      onLog: (line: string) => this.appendLog(line),
      lastLog: () => this.logs.at(-1),
    };
    try {
      const keyPath = await ensureColabSshKey();
      await ensureG4Session(cliPath, meta.session, signal, cb);
      this.billingLikely = true;

      this.setPhase("building", "Connecting to Colab G4 over SSH…");
      await runRemoteProvision({
        cliPath,
        keyPath,
        session: meta.session,
        tier: meta.tier,
        context: meta.context,
        signal,
        cb,
      });

      this.setPhase("tunneling", `Opening SSH tunnel on 127.0.0.1:${meta.port}…`);
      await this.connectTunnel(cliPath, keyPath, meta, signal);
    } catch (error) {
      if (signal.aborted) return;
      this.clearIdleTimer();
      const message =
        error instanceof Error ? error.message : "Failed to start Colab G4.";
      this.appendLog(`[error] ${message}`);
      this.emit({
        status: "error",
        message,
        session: meta.session,
        billingActive: this.billingLikely,
        logs: this.logs,
      });
    }
  }

  private async connectTunnel(
    cliPath: string,
    keyPath: string,
    meta: ActiveRunMeta,
    signal: AbortSignal,
  ): Promise<void> {
    const endpoint = `http://127.0.0.1:${meta.port}/v1`;
    const handle = await openColabTunnel({
      cliPath,
      session: meta.session,
      keyPath,
      port: meta.port,
      signal,
      onLog: (line) => this.appendLog(line),
      onDrop: (reason) => {
        if (this.tunnel !== handle) return;
        this.tunnel = undefined;
        this.appendLog(`[tunnel] Dropped: ${reason}`);
        this.emit({
          status: "tunnel-dropped",
          ...meta,
          idleStopAt: this.idleStopAt,
          endpoint,
          message: reason,
          logs: this.logs,
        });
      },
    });

    this.tunnel = handle;
    const sync = await this.syncOpenCodeRegistration(endpoint, meta);
    this.appendLog(
      sync.synced
        ? `[opencode] Registered ${meta.openCodeModelId}`
        : `[opencode] ${sync.note ?? "Skipped OpenCode config sync"}`,
    );
    this.appendLog(`[tunnel] Ready at ${endpoint}`);
    this.emit({
      status: "running",
      ...meta,
      endpoint,
      openCodeSynced: sync.synced,
      openCodeNote: sync.note,
      logs: this.logs,
    });
    this.scheduleIdleStop();
  }

  private async syncOpenCodeRegistration(
    endpoint: string,
    meta: ActiveRunMeta,
  ): Promise<{ synced: boolean; note?: string }> {
    const written = await registerColabInOpenCode({
      endpoint,
      tier: meta.tier,
      context: meta.context,
      modelName: meta.modelName,
    }).catch((err) => ({
      synced: false,
      configPath: "",
      note:
        err instanceof Error
          ? err.message
          : "Couldn't write OpenCode provider config.",
    }));
    if (!written.synced) return { synced: false, note: written.note };

    const reloadNote = await this.reloadOpenCode?.().catch((err) =>
      err instanceof Error ? err.message : "OpenCode reload deferred.",
    );
    return { synced: true, note: reloadNote };
  }

  async reconnectTunnel(): Promise<ColabGpuState> {
    if (this.current.status !== "tunnel-dropped" || !this.meta) {
      return this.current;
    }
    const cliPath = await findColabCli();
    if (!cliPath) throw new Error("google-colab-cli is not installed.");
    const keyPath = await ensureColabSshKey();
    const controller = new AbortController();
    this.abortController = controller;
    const meta = this.meta;
    this.setPhase(
      "tunneling",
      `Reconnecting SSH tunnel on 127.0.0.1:${meta.port}…`,
    );

    try {
      await this.connectTunnel(cliPath, keyPath, meta, controller.signal);
    } catch (error) {
      if (!controller.signal.aborted) {
        const message =
          error instanceof Error ? error.message : "Couldn't reconnect tunnel.";
        this.emit({
          status: "tunnel-dropped",
          ...meta,
          idleStopAt: this.idleStopAt,
          endpoint: `http://127.0.0.1:${meta.port}/v1`,
          message,
          logs: this.logs,
        });
      }
    }
    return this.current;
  }

  async stop(): Promise<ColabGpuState> {
    const session = this.meta?.session ?? DEFAULT_COLAB_SESSION;
    const startedAt = this.meta?.startedAt;

    this.clearIdleTimer();
    this.abortController?.abort();
    this.abortController = undefined;

    this.emit({ status: "stopping", session, startedAt, logs: this.logs });
    await this.tunnel?.stop();
    this.tunnel = undefined;
    await this.activeJob?.catch(() => {});

    const cliPath = await findColabCli();
    if (cliPath) {
      const run = await runExecutable(
        cliPath,
        ["stop", "-s", session],
        STOP_TIMEOUT_MS,
      ).catch(() => undefined);
      const combined = run ? `${run.stdout}\n${run.output}` : "";
      const alreadyGone = NO_SESSION_PATTERN.test(combined);
      if ((!run || (run.code !== 0 && !alreadyGone)) && this.billingLikely) {
        const message =
          cleanCliText(combined).slice(0, 220) ||
          `Couldn't confirm 'colab stop -s ${session}'. Check Colab sessions to ensure billing stopped.`;
        this.emit({
          status: "error",
          message,
          session,
          billingActive: true,
          logs: this.logs,
        });
        return this.current;
      }
    }

    await unregisterColabFromOpenCode().catch(() => {});
    await this.reloadOpenCode?.().catch(() => {});

    this.billingLikely = false;
    this.meta = undefined;
    this.emit({ status: "idle" });
    return this.current;
  }
}

export const colabGpuRuntime = new ColabGpuRuntime();
