import { Popover } from "@base-ui/react/popover";
import { Cpu, Power, RefreshCw, Settings2 } from "lucide-react";
import {
  COLAB_G4_BURN_RATE,
  COLAB_TIERS,
  isColabBilling,
  type ColabGpuState,
} from "../../../shared/colab-gpu";
import { openAgentSettings } from "../../lib/settings-page";
import { Spinner } from "../../ui/ui";
import {
  estimateColabBurn,
  formatColabElapsed,
  type ColabRuntimeController,
} from "./useColabRuntime";
import "./colab-gpu.css";

function statusHeading(gpu: ColabGpuState): {
  title: string;
  tone: "live" | "warn" | "booting" | "off";
} {
  if (gpu.status === "running") {
    return { title: "Colab G4 · Running", tone: "live" };
  }
  if (gpu.status === "tunnel-dropped") {
    return { title: "Tunnel dropped · Billing", tone: "warn" };
  }
  if (gpu.status === "starting") {
    return { title: "Colab G4 · Starting", tone: "booting" };
  }
  if (gpu.status === "stopping") {
    return { title: "Colab G4 · Stopping", tone: "booting" };
  }
  if (gpu.status === "error") {
    return {
      title: gpu.billingActive ? "Stop failed · Check Colab" : "Colab G4 error",
      tone: "warn",
    };
  }
  return { title: "Colab G4 · Stopped", tone: "off" };
}

function popoverDetails(gpu: ColabGpuState, now: number) {
  const startedAt =
    gpu.status === "starting" ||
    gpu.status === "running" ||
    gpu.status === "tunnel-dropped"
      ? gpu.startedAt
      : undefined;
  const elapsed = startedAt ? formatColabElapsed(startedAt, now) : undefined;
  const burn = startedAt ? estimateColabBurn(startedAt, now) : undefined;
  const model =
    gpu.status === "starting" ||
    gpu.status === "running" ||
    gpu.status === "tunnel-dropped"
      ? COLAB_TIERS[gpu.tier].label
      : undefined;
  const endpoint =
    gpu.status === "running" || gpu.status === "tunnel-dropped"
      ? gpu.endpoint
      : undefined;
  return { elapsed, burn, model, endpoint };
}

function popoverSubtitle(
  elapsed: string | undefined,
  burn: string | undefined,
  billing: boolean,
): string {
  if (elapsed && burn) return `${elapsed} · ~${burn} CU used`;
  if (billing) return `${COLAB_G4_BURN_RATE.toFixed(2)} CU/hr`;
  return "0.00 CU/hr";
}

function popoverGlyph(tone: "live" | "warn" | "booting" | "off") {
  if (tone === "booting") return <Spinner size={12} />;
  if (tone === "off") return <Cpu size={13} />;
  return <span className="colab-dot" data-warn={tone === "warn" || undefined} />;
}

function idleLabel(gpu: ColabGpuState): string | undefined {
  if (
    gpu.status !== "starting" &&
    gpu.status !== "running" &&
    gpu.status !== "tunnel-dropped"
  ) {
    return undefined;
  }
  if (gpu.idleStopMinutes === 0) return "Off";
  if (gpu.idleStopMinutes === 60) return "1hr";
  return `${gpu.idleStopMinutes}min`;
}

function ColabPopoverRows({
  gpu,
  billing,
  model,
  endpoint,
}: {
  gpu: ColabGpuState;
  billing: boolean;
  model?: string;
  endpoint?: string;
}) {
  const idle = idleLabel(gpu);

  return (
    <div className="colab-pop-rows">
      {model && (
        <div className="colab-pop-row">
          <span>Model</span>
          <b>GLM-5.3 ({model})</b>
        </div>
      )}
      <div className="colab-pop-row">
        <span>Burn rate</span>
        <b>{billing ? `${COLAB_G4_BURN_RATE.toFixed(2)} CU/hr` : "Off"}</b>
      </div>
      {idle && (
        <div className="colab-pop-row">
          <span>Auto-stop idle</span>
          <b>{idle}</b>
        </div>
      )}
      {endpoint && (
        <div className="colab-pop-row">
          <span>Endpoint</span>
          <b>{endpoint.replace(/^http:\/\//, "")}</b>
        </div>
      )}
      {gpu.status === "starting" && (
        <div className="colab-pop-row">
          <span>Phase</span>
          <b>{gpu.stepLabel}</b>
        </div>
      )}
      {gpu.status === "error" && (
        <p className="colab-pop-error">{gpu.message}</p>
      )}
    </div>
  );
}

function ColabPopoverActions({
  runtime,
  billing,
  onClose,
}: {
  runtime: ColabRuntimeController;
  billing: boolean;
  onClose?: () => void;
}) {
  return (
    <div className="colab-actions-between">
      {runtime.gpu.status === "tunnel-dropped" ? (
        <button
          type="button"
          className="primary"
          onClick={() => void runtime.reconnect()}
        >
          <RefreshCw size={12} />
          Reconnect
        </button>
      ) : (
        <button
          type="button"
          onClick={() => {
            onClose?.();
            openAgentSettings("opencode");
          }}
        >
          <Settings2 size={12} />
          Configure…
        </button>
      )}
      {billing && (
        <button
          type="button"
          className="colab-danger colab-nowrap"
          onClick={() => void runtime.stop()}
        >
          <Power size={12} />
          Stop VM
        </button>
      )}
    </div>
  );
}

/** Shared status & quick-stop popover anchored to the Activity Bar or Composer pill. */
export function ColabGpuPopup({
  runtime,
  side,
  align = "end",
  onClose,
}: {
  runtime: ColabRuntimeController;
  side: "top" | "right";
  align?: "start" | "center" | "end";
  onClose?: () => void;
}) {
  const { gpu, now } = runtime;
  const heading = statusHeading(gpu);
  const billing = isColabBilling(gpu);
  const { elapsed, burn, model, endpoint } = popoverDetails(gpu, now);

  return (
    <Popover.Portal>
      <Popover.Positioner
        className="composer-popup-positioner"
        side={side}
        align={align}
        sideOffset={8}
      >
        <Popover.Popup
          data-shortcut-passive
          className="composer-select-popup colab-gpu-popup"
        >
          <div className="colab-pop-now" data-tone={heading.tone}>
            <div className="colab-pop-title">
              {popoverGlyph(heading.tone)}
              <div className="colab-pop-text">
                <strong>{heading.title}</strong>
                <small>{popoverSubtitle(elapsed, burn, billing)}</small>
              </div>
            </div>
          </div>

          <ColabPopoverRows
            gpu={gpu}
            billing={billing}
            model={model}
            endpoint={endpoint}
          />
          <ColabPopoverActions
            runtime={runtime}
            billing={billing}
            onClose={onClose}
          />
        </Popover.Popup>
      </Popover.Positioner>
    </Popover.Portal>
  );
}
