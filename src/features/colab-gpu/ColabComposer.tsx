import { useState } from "react";
import { Popover } from "@base-ui/react/popover";
import { Play, Power, RefreshCw, Square } from "lucide-react";
import {
  COLAB_G4_BURN_RATE,
  COLAB_TIERS,
  isColabOpenCodeModel,
  tierFromColabModel,
} from "../../../shared/colab-gpu";
import { Spinner } from "../../ui/ui";
import { ColabGpuPopup } from "./ColabPopover";
import { formatColabElapsed, useColabRuntime } from "./useColabRuntime";
import "./colab-gpu.css";

function pillAppearance(
  gpu: ReturnType<typeof useColabRuntime>["gpu"],
  now: number,
): { tone: "live" | "booting" | "warn"; text: string } {
  if (gpu.status === "running") {
    return { tone: "live", text: `G4 · ${formatColabElapsed(gpu.startedAt, now)}` };
  }
  if (gpu.status === "starting") return { tone: "booting", text: "G4 booting" };
  if (gpu.status === "stopping") return { tone: "booting", text: "G4 stopping" };
  return { tone: "warn", text: "Tunnel lost" };
}

/** Compact pill placed in the Composer usage slot for threads using a Colab G4 model. */
export function ColabComposerPill({ modelId }: { modelId?: string }) {
  const runtime = useColabRuntime();
  const [open, setOpen] = useState(false);
  const { gpu, now } = runtime;

  if (!isColabOpenCodeModel(modelId) || gpu.status === "idle") return null;

  const { tone, text } = pillAppearance(gpu, now);

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        type="button"
        className="colab-composer-pill"
        data-tone={tone}
        title="Colab G4 GPU status & Stop"
      >
        {tone === "booting" ? (
          <Spinner size={11} />
        ) : (
          <span
            className="colab-dot"
            data-warn={tone === "warn" || undefined}
          />
        )}
        <span>{text}</span>
      </Popover.Trigger>
      <ColabGpuPopup
        runtime={runtime}
        side="top"
        align="end"
        onClose={() => setOpen(false)}
      />
    </Popover.Root>
  );
}

/** Inline banner above the Composer prompt when a Colab thread's VM is stopped, booting, or dropped. */
export function ColabComposerBanner({ modelId }: { modelId?: string }) {
  const runtime = useColabRuntime();
  const { gpu } = runtime;

  if (!isColabOpenCodeModel(modelId) || gpu.status === "running") return null;

  if (gpu.status === "idle") {
    const tier = tierFromColabModel(modelId);
    const info = COLAB_TIERS[tier];
    return (
      <div className="colab-composer-banner" role="status">
        <span>
          <strong>Colab G4 is stopped.</strong> Start it to chat with{" "}
          <code>GLM-5.3-Flash</code> (~{info.coldStart} ·{" "}
          {COLAB_G4_BURN_RATE.toFixed(2)} CU/hr).
        </span>
        <button
          type="button"
          className="primary colab-nowrap"
          onClick={() => void runtime.start({ tier, context: 131072 })}
        >
          <Play size={12} />
          Start G4 GPU
        </button>
      </div>
    );
  }

  if (gpu.status === "starting") {
    return (
      <div className="colab-composer-banner" data-tone="booting" role="status">
        <span className="colab-banner-inline">
          <Spinner size={12} />
          <strong>Booting Colab G4:</strong> {gpu.stepLabel}
        </span>
        <button
          type="button"
          className="colab-danger colab-nowrap"
          onClick={() => void runtime.stop()}
        >
          <Square size={11} />
          Cancel
        </button>
      </div>
    );
  }

  if (gpu.status === "tunnel-dropped") {
    return (
      <div className="colab-composer-banner" data-tone="warn" role="alert">
        <span>
          <strong>SSH tunnel dropped</strong> (Colab VM is still billing{" "}
          {COLAB_G4_BURN_RATE.toFixed(2)} CU/hr).
        </span>
        <div className="colab-actions-row">
          <button
            type="button"
            className="primary colab-nowrap"
            onClick={() => void runtime.reconnect()}
          >
            <RefreshCw size={12} />
            Reconnect
          </button>
          <button
            type="button"
            className="colab-danger colab-nowrap"
            onClick={() => void runtime.stop()}
          >
            <Power size={12} />
            Stop VM
          </button>
        </div>
      </div>
    );
  }

  return null;
}
