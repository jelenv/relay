import { useState } from "react";
import {
  Check,
  Copy,
  Play,
  Power,
  RefreshCw,
  Square,
  Terminal,
} from "lucide-react";
import {
  COLAB_G4_BURN_RATE,
  COLAB_TIERS,
  colabTiers,
  DEFAULT_COLAB_IDLE_MINUTES,
  type ColabBootPhase,
  type ColabContext,
  type ColabGpuStartOptions,
  type ColabGpuState,
  type ColabIdleMinutes,
  type ColabTier,
} from "../../../shared/colab-gpu";
import { Segmented, SettingsFooter, SettingsRow } from "../../ui/SettingsCard";
import { ErrorBox, Spinner } from "../../ui/ui";
import {
  estimateColabBurn,
  formatColabElapsed,
  type ColabRuntimeController,
} from "./useColabRuntime";

const BOOT_STEPS: readonly { phases: readonly ColabBootPhase[]; label: string }[] = [
  { phases: ["allocating"], label: "Allocate G4" },
  { phases: ["building"], label: "Build Maya" },
  { phases: ["downloading"], label: "Weights" },
  { phases: ["loading", "tunneling"], label: "Load & tunnel" },
];

function stepIndexFor(phase: ColabBootPhase): number {
  const index = BOOT_STEPS.findIndex((step) => step.phases.includes(phase));
  return index < 0 ? 0 : index;
}

const IDLE_OPTIONS = [
  ["30", "30min"],
  ["60", "1hr"],
  ["0", "Off"],
] as const;

function parseIdleMinutes(value: string): ColabIdleMinutes {
  if (value === "60") return 60;
  if (value === "0") return 0;
  return 30;
}

function ColabTierPicker({
  tier,
  onChange,
}: {
  tier: ColabTier;
  onChange: (tier: ColabTier) => void;
}) {
  return (
    <div className="colab-tier-grid" role="radiogroup" aria-label="Quantization">
      {colabTiers.map((key) => {
        const item = COLAB_TIERS[key];
        return (
          <button
            key={key}
            type="button"
            role="radio"
            aria-checked={tier === key}
            className={`colab-tier-btn ${tier === key ? "active" : ""}`}
            onClick={() => onChange(key)}
          >
            <strong>{item.label}</strong>
            <small>
              {item.speed} · {item.size}
            </small>
          </button>
        );
      })}
    </div>
  );
}

function ColabLaunchConfig({
  stopping,
  onStart,
}: {
  stopping: boolean;
  onStart: (options: ColabGpuStartOptions) => void;
}) {
  const [tier, setTier] = useState<ColabTier>("2.51");
  const [context, setContext] = useState<ColabContext>(131072);
  const [idleStopMinutes, setIdleStopMinutes] = useState<ColabIdleMinutes>(
    DEFAULT_COLAB_IDLE_MINUTES,
  );
  const info = COLAB_TIERS[tier];

  return (
    <>
      <SettingsRow
        label="Quantization"
        hint={`GLM-5.3-Flash Uncensored EXL3 + DFlash2 · Cold start ~${info.coldStart} (${info.size})`}
        below={<ColabTierPicker tier={tier} onChange={setTier} />}
      />
      <SettingsRow
        label="Context window"
        hint="131K uses k8v4 cache for peak speed; 262K streams int8 KV."
      >
        <Segmented
          label="Context window"
          value={String(context)}
          options={[
            ["131072", "131K"],
            ["262144", "262K"],
          ]}
          onChange={(next) =>
            setContext(next === "262144" ? 262144 : 131072)
          }
        />
      </SettingsRow>
      <SettingsRow
        label="Auto-stop when idle"
        hint="Runs colab stop automatically when no Colab turns are active."
      >
        <Segmented
          label="Auto-stop when idle"
          value={String(idleStopMinutes)}
          options={IDLE_OPTIONS}
          onChange={(next) => setIdleStopMinutes(parseIdleMinutes(next))}
        />
      </SettingsRow>
      <SettingsFooter
        note={`Burns ${COLAB_G4_BURN_RATE.toFixed(2)} CU/hr on G4 until stopped.`}
      >
        <button
          type="button"
          className="primary colab-nowrap"
          disabled={stopping}
          onClick={() => onStart({ tier, context, idleStopMinutes })}
        >
          {stopping ? <Spinner size={12} /> : <Play size={13} />}
          {stopping ? "Stopping VM…" : "Start G4 GPU"}
        </button>
      </SettingsFooter>
    </>
  );
}

function ColabStartingPanel({
  gpu,
  now,
  onStop,
}: {
  gpu: Extract<ColabGpuState, { status: "starting" }>;
  now: number;
  onStop: () => void;
}) {
  const [showLogs, setShowLogs] = useState(true);
  const currentStep = stepIndexFor(gpu.phase);
  const info = COLAB_TIERS[gpu.tier];

  return (
    <div className="colab-progress-box">
      <div className="colab-progress-head">
        <strong>
          <Spinner size={13} />
          {gpu.stepLabel}
        </strong>
        <span>
          {formatColabElapsed(gpu.startedAt, now)} · typical {info.coldStart}
        </span>
      </div>
      <div className="colab-steps">
        {BOOT_STEPS.map((step, i) => {
          const pct = i < currentStep ? 100 : i === currentStep ? 60 : 0;
          const active = i === currentStep;
          return (
            <div
              key={step.label}
              className="colab-step"
              data-active={active || undefined}
            >
              <div className="colab-step-bar">
                <div className="colab-step-fill" style={{ width: `${pct}%` }} />
              </div>
              <span>{step.label}</span>
            </div>
          );
        })}
      </div>
      {showLogs && gpu.logs.length > 0 && (
        <pre className="colab-log">{gpu.logs.slice(-24).join("\n")}</pre>
      )}
      <div className="colab-actions-between">
        <button type="button" onClick={() => setShowLogs((open) => !open)}>
          <Terminal size={13} />
          {showLogs ? "Hide log" : "Show log"}
        </button>
        <button type="button" className="colab-danger" onClick={onStop}>
          <Square size={12} />
          Cancel &amp; stop VM
        </button>
      </div>
    </div>
  );
}

function openCodeHint(
  gpu: Extract<ColabGpuState, { status: "running" | "tunnel-dropped" }>,
): string {
  if (gpu.status === "tunnel-dropped") {
    return `Model ${gpu.openCodeModelId} will resume once the tunnel reconnects.`;
  }
  if (gpu.openCodeNote) return gpu.openCodeNote;
  if (gpu.openCodeSynced) {
    return `Added under Colab G4 in OpenCode's model picker (${gpu.openCodeModelId}).`;
  }
  return "Could not update opencode.json; point OpenCode to this endpoint manually.";
}

function ColabLivePanel({
  gpu,
  now,
  onReconnect,
  onSetIdleStop,
  onStop,
}: {
  gpu: Extract<ColabGpuState, { status: "running" | "tunnel-dropped" }>;
  now: number;
  onReconnect: () => void;
  onSetIdleStop: (minutes: ColabIdleMinutes) => void;
  onStop: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const dropped = gpu.status === "tunnel-dropped";
  const ctxLabel = gpu.context === 262144 ? "262K" : "131K";

  function copyEndpoint() {
    void navigator.clipboard?.writeText(gpu.endpoint).catch(() => {});
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1400);
  }

  return (
    <>
      <div className="colab-running-banner" data-warn={dropped || undefined}>
        <div className="colab-running-meta">
          <strong>
            <span className="colab-dot" data-warn={dropped || undefined} />
            {dropped
              ? "Tunnel dropped · Colab VM is still billing"
              : `Running · ${gpu.modelName}`}
          </strong>
          <small>
            Up {formatColabElapsed(gpu.startedAt, now)} · ~
            {estimateColabBurn(gpu.startedAt, now)} CU (
            {COLAB_G4_BURN_RATE.toFixed(2)} CU/hr) · {ctxLabel} ctx
          </small>
        </div>
        <div className="colab-actions-row">
          {dropped && (
            <button type="button" className="primary" onClick={onReconnect}>
              <RefreshCw size={12} />
              Reconnect
            </button>
          )}
          <button
            type="button"
            className="colab-danger colab-nowrap"
            onClick={onStop}
          >
            <Power size={13} />
            Stop &amp; end billing
          </button>
        </div>
      </div>
      <SettingsRow label="OpenCode model" hint={openCodeHint(gpu)}>
        <code className="colab-endpoint">{gpu.endpoint}</code>
        <button type="button" onClick={copyEndpoint}>
          {copied ? <Check size={13} /> : <Copy size={13} />}
          {copied ? "Copied" : "Copy"}
        </button>
      </SettingsRow>
      <SettingsRow
        label="Auto-stop when idle"
        hint="Ends billing automatically if no Colab turns arrive."
      >
        <Segmented
          label="Auto-stop when idle"
          value={String(gpu.idleStopMinutes)}
          options={IDLE_OPTIONS}
          onChange={(next) => onSetIdleStop(parseIdleMinutes(next))}
        />
      </SettingsRow>
    </>
  );
}

/** Start/progress/running/stop controls inside OpenCode's Colab Labs card. */
export function ColabGpuControls({
  runtime,
}: {
  runtime: ColabRuntimeController;
}) {
  const { gpu, now, error } = runtime;

  return (
    <>
      {(gpu.status === "idle" || gpu.status === "stopping") && (
        <ColabLaunchConfig
          stopping={gpu.status === "stopping"}
          onStart={(opts) => void runtime.start(opts)}
        />
      )}

      {gpu.status === "starting" && (
        <ColabStartingPanel
          gpu={gpu}
          now={now}
          onStop={() => void runtime.stop()}
        />
      )}

      {(gpu.status === "running" || gpu.status === "tunnel-dropped") && (
        <ColabLivePanel
          gpu={gpu}
          now={now}
          onReconnect={() => void runtime.reconnect()}
          onSetIdleStop={(minutes) => void runtime.setIdleStop(minutes)}
          onStop={() => void runtime.stop()}
        />
      )}

      {gpu.status === "error" && (
        <div className="colab-progress-box">
          <ErrorBox error={gpu.message} />
          {gpu.logs.length > 0 && (
            <pre className="colab-log">{gpu.logs.slice(-20).join("\n")}</pre>
          )}
          <div className="colab-actions-row">
            {gpu.billingActive && (
              <button
                type="button"
                className="colab-danger"
                onClick={() => void runtime.stop()}
              >
                <Power size={13} />
                Retry stop VM
              </button>
            )}
            <button
              type="button"
              onClick={() => void runtime.stop()}
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {!!error && (
        <div className="colab-disclosure-error">
          <ErrorBox error={error} />
        </div>
      )}
    </>
  );
}
