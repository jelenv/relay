import { useState } from "react";
import { Popover } from "@base-ui/react/popover";
import { Cpu } from "lucide-react";
import { COLAB_G4_BURN_RATE } from "../../../shared/colab-gpu";
import { ColabGpuPopup } from "./ColabPopover";
import { useColabRuntime } from "./useColabRuntime";
import "./colab-gpu.css";

function activityBadge(gpu: ReturnType<typeof useColabRuntime>["gpu"]): {
  tone: "live" | "booting" | "warn";
  label: string;
} {
  if (gpu.status === "running") {
    return {
      tone: "live",
      label: `Colab G4 running (${COLAB_G4_BURN_RATE.toFixed(2)} CU/hr)`,
    };
  }
  if (gpu.status === "starting") {
    return { tone: "booting", label: "Colab G4 starting…" };
  }
  if (gpu.status === "stopping") {
    return { tone: "booting", label: "Colab G4 stopping…" };
  }
  if (gpu.status === "tunnel-dropped") {
    return { tone: "warn", label: "Colab G4 tunnel dropped — still billing" };
  }
  return { tone: "warn", label: "Colab G4 status" };
}

/**
 * Activity Bar indicator for an active Google Colab G4 runtime. Stays hidden
 * when idle; stays visible across every thread while billing so a G4 VM can't
 * be forgotten when you switch to another agent.
 */
export function ColabActivityButton({
  side = "right",
  iconSize = 18,
}: {
  side?: "right" | "top";
  iconSize?: number;
}) {
  const runtime = useColabRuntime();
  const [open, setOpen] = useState(false);
  const { gpu } = runtime;

  if (gpu.status === "idle") return null;

  const { tone, label } = activityBadge(gpu);

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        type="button"
        className="activity-bar-button colab-activity-trigger"
        title={label}
        aria-label={label}
      >
        <Cpu size={iconSize} />
        <span className="colab-activity-badge" data-tone={tone} aria-hidden />
      </Popover.Trigger>
      <ColabGpuPopup
        runtime={runtime}
        side={side}
        align="end"
        onClose={() => setOpen(false)}
      />
    </Popover.Root>
  );
}
