import { useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Cpu,
  Download,
  ExternalLink,
  LogIn,
  LogOut,
  RefreshCw,
} from "lucide-react";
import {
  COLAB_G4_BURN_RATE,
  type ColabGpuState,
  type ColabSetupState,
  type ColabSignInAttempt,
  type ColabUsage,
} from "../../../shared/colab-gpu";
import { api } from "../../lib/api";
import { SettingsCard, SettingsRow } from "../../ui/SettingsCard";
import { ErrorBox, Spinner } from "../../ui/ui";
import { ColabGpuControls } from "./ColabGpuControls";
import { useColabRuntime } from "./useColabRuntime";
import { useColabSetup, type ColabSetupController } from "./useColabSetup";
import "./colab-gpu.css";

function formatBalance(usage: ColabUsage): string {
  const rate = `${usage.ratePerHour.toFixed(2)} CU/hr`;
  const active =
    usage.activeAssignments > 0 ? ` · ${usage.activeAssignments} active` : "";
  return `${usage.balance.toFixed(2)} CU · ${rate}${active}`;
}

function ColabSignInCodeRow({
  attempt,
  busy,
  onComplete,
  onCancel,
}: {
  attempt: ColabSignInAttempt;
  busy?: string;
  onComplete: (code: string) => void;
  onCancel: () => void;
}) {
  const [code, setCode] = useState("");
  const trimmed = code.trim();

  return (
    <SettingsRow
      label="Finish Google Colab sign-in"
      hint="Approve access in your browser, then paste the authorization code Google displays."
      below={
        <form
          className="colab-code-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (trimmed && !busy) onComplete(trimmed);
          }}
        >
          <input
            type="text"
            value={code}
            disabled={!!busy}
            placeholder="Paste authorization code"
            aria-label="Google Colab authorization code"
            autoFocus
            onChange={(e) => setCode(e.target.value)}
          />
          <button
            type="submit"
            className="primary"
            disabled={!trimmed || !!busy}
          >
            {busy ? <Spinner size={12} /> : null}
            Continue
          </button>
          <button
            type="button"
            disabled={!!busy}
            onClick={() => void api.openExternal(attempt.url)}
          >
            <ExternalLink size={13} />
            Open link
          </button>
          <button type="button" disabled={!!busy} onClick={onCancel}>
            Cancel
          </button>
        </form>
      }
    />
  );
}

function ColabMissingCliRow({
  setup,
  busy,
  loading,
  onInstall,
  onRefresh,
}: {
  setup: Extract<ColabSetupState, { status: "missing-cli" }>;
  busy?: string;
  loading: boolean;
  onInstall: () => void;
  onRefresh: () => void;
}) {
  return (
    <SettingsRow
      label="google-colab-cli not installed"
      hint={
        setup.installCommand
          ? `Relay uses colab to manage Colab runtimes on this computer. Runs ${setup.installCommand}.`
          : "Install uv or Python on this computer, then install google-colab-cli and press Check again."
      }
    >
      {setup.installCommand ? (
        <button
          type="button"
          className="primary"
          disabled={!!busy}
          onClick={onInstall}
        >
          {busy ? <Spinner size={12} /> : <Download size={14} />}
          {busy ?? `Install with ${setup.installer}`}
        </button>
      ) : (
        <button type="button" disabled={loading} onClick={onRefresh}>
          <RefreshCw size={13} />
          Check again
        </button>
      )}
    </SettingsRow>
  );
}

function ColabReadyRow({
  setup,
  busy,
  loading,
  onRefresh,
  onSignOut,
}: {
  setup: Extract<ColabSetupState, { status: "ready" }>;
  busy?: string;
  loading: boolean;
  onRefresh: () => void;
  onSignOut: () => void;
}) {
  return (
    <SettingsRow
      label="Signed in to Google Colab"
      hint={`${formatBalance(setup.usage)}${setup.version ? ` · colab ${setup.version}` : ""}`}
    >
      <button type="button" disabled={loading || !!busy} onClick={onRefresh}>
        {loading ? <Spinner size={12} /> : <RefreshCw size={13} />}
        Refresh
      </button>
      <button type="button" disabled={!!busy} onClick={onSignOut}>
        {busy ? <Spinner size={12} /> : <LogOut size={14} />}
        Sign out
      </button>
    </SettingsRow>
  );
}

function ColabSetupBody({ state }: { state: ColabSetupController }) {
  const { setup, loading, busy, attempt } = state;

  if (loading && !setup) {
    return (
      <SettingsRow label="Checking Google Colab CLI…">
        <Spinner size={13} />
      </SettingsRow>
    );
  }

  if (!setup) return null;

  if (attempt) {
    return (
      <ColabSignInCodeRow
        attempt={attempt}
        busy={busy}
        onComplete={(code) => void state.completeSignIn(code)}
        onCancel={() => void state.cancelSignIn()}
      />
    );
  }

  if (setup.status === "missing-cli") {
    return (
      <ColabMissingCliRow
        setup={setup}
        busy={busy}
        loading={loading}
        onInstall={() => void state.install()}
        onRefresh={() => void state.refresh()}
      />
    );
  }

  if (setup.status === "signed-out") {
    return (
      <SettingsRow
        label="Sign in to Google Colab"
        hint={`colab ${setup.version ?? "installed"} · Needs Colab Pro, AI Pro, or AI Ultra compute units (10.05 CU/hr on G4).`}
      >
        <button
          type="button"
          className="primary"
          disabled={!!busy}
          onClick={() => void state.startSignIn()}
        >
          {busy ? <Spinner size={12} /> : <LogIn size={14} />}
          {busy ?? "Sign in"}
        </button>
      </SettingsRow>
    );
  }

  if (setup.status === "ready") {
    return (
      <ColabReadyRow
        setup={setup}
        busy={busy}
        loading={loading}
        onRefresh={() => void state.refresh()}
        onSignOut={() => void state.signOut()}
      />
    );
  }

  return (
    <SettingsRow label="Couldn't check Google Colab" hint={setup.message}>
      <button
        type="button"
        disabled={loading}
        onClick={() => void state.refresh()}
      >
        {loading ? <Spinner size={12} /> : <RefreshCw size={13} />}
        Try again
      </button>
    </SettingsRow>
  );
}

function disclosureBadge(
  gpu: ColabGpuState,
  setup?: ColabSetupState,
): { text: string; tone?: "live" | "warn" | "ready" } {
  if (gpu.status === "running") {
    return { text: `Live · ${COLAB_G4_BURN_RATE.toFixed(2)} CU/hr`, tone: "live" };
  }
  if (gpu.status === "tunnel-dropped") {
    return { text: "Tunnel dropped", tone: "warn" };
  }
  if (gpu.status === "starting") return { text: "Starting…" };
  if (gpu.status === "stopping") return { text: "Stopping…" };
  if (setup?.status === "ready") {
    return { text: `${setup.usage.balance.toFixed(1)} CU`, tone: "ready" };
  }
  return { text: "Optional" };
}

/**
 * Quiet Labs disclosure inside OpenCode's detail panel: stays collapsed until
 * opened so users without Colab compute units aren't bothered by it.
 */
export function ColabGpuCard() {
  const [expanded, setExpanded] = useState(false);
  const state = useColabSetup(expanded);
  const runtime = useColabRuntime();
  const badge = disclosureBadge(runtime.gpu, state.setup);
  const showControls =
    state.setup?.status === "ready" || runtime.gpu.status !== "idle";

  return (
    <>
      <h5 className="agent-detail-section">Labs</h5>
      <SettingsCard>
        <button
          type="button"
          className="colab-disclosure-head"
          aria-expanded={expanded}
          onClick={() => setExpanded((open) => !open)}
        >
          <span className="colab-disclosure-text">
            <span className="colab-disclosure-title">
              <Cpu size={14} />
              Google Colab G4 GPU
              <span
                className="colab-disclosure-badge"
                data-tone={badge.tone}
              >
                {badge.text}
              </span>
            </span>
            <small>
              Run GLM-5.3-Flash on your own Colab compute units through
              OpenCode.
            </small>
          </span>
          {expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
        </button>
        {expanded && (
          <div className="colab-disclosure-body">
            <ColabSetupBody state={state} />
            {showControls && <ColabGpuControls runtime={runtime} />}
            {!!state.error && (
              <div className="colab-disclosure-error">
                <ErrorBox error={state.error} />
              </div>
            )}
          </div>
        )}
      </SettingsCard>
    </>
  );
}
