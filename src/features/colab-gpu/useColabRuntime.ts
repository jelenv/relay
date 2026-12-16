import { useContext, useEffect, useState, useSyncExternalStore } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import {
  COLAB_G4_BURN_RATE,
  isColabBilling,
  type ColabGpuStartOptions,
  type ColabGpuState,
  type ColabIdleMinutes,
} from "../../../shared/colab-gpu";
import { api } from "../../lib/api";

let current: ColabGpuState = { status: "idle" };
const subscribers = new Set<() => void>();
let unsubIpc: (() => void) | undefined;
let hydrated = false;

function setSnapshot(next: ColabGpuState) {
  current = next;
  for (const listener of subscribers) listener();
}

function subscribeStore(listener: () => void): () => void {
  subscribers.add(listener);
  if (!unsubIpc) {
    unsubIpc = api.onColabGpuState?.((next) => setSnapshot(next));
  }
  if (!hydrated) {
    hydrated = true;
    void api
      .colabGpuState?.()
      .then((initial) => {
        if (initial) setSnapshot(initial);
      })
      .catch(() => {});
  }
  return () => {
    subscribers.delete(listener);
    if (subscribers.size === 0 && unsubIpc) {
      unsubIpc();
      unsubIpc = undefined;
      hydrated = false;
    }
  };
}

function getSnapshot(): ColabGpuState {
  return current;
}

export function formatColabElapsed(startedAt: number, now: number): string {
  const total = Math.max(0, Math.floor((now - startedAt) / 1000));
  const mins = Math.floor(total / 60);
  const secs = String(total % 60).padStart(2, "0");
  return `${mins}m ${secs}s`;
}

export function estimateColabBurn(startedAt: number, now: number): string {
  const hours = Math.max(0, (now - startedAt) / 3_600_000);
  return (hours * COLAB_G4_BURN_RATE).toFixed(2);
}

/** Shared hook for Relay's managed Google Colab G4 runtime state across Settings and threads. */
export function useColabRuntime() {
  const qc = useContext(QueryClientContext);
  const gpu = useSyncExternalStore(subscribeStore, getSnapshot);
  const [error, setError] = useState<unknown>();
  const [now, setNow] = useState(() => Date.now());
  const billing = isColabBilling(gpu);

  useEffect(() => {
    if (gpu.status === "running" || gpu.status === "idle") {
      void qc?.invalidateQueries({ queryKey: ["agent-models", "opencode"] });
    }
  }, [gpu.status, qc]);

  useEffect(() => {
    if (!billing) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [billing]);

  async function start(options: ColabGpuStartOptions) {
    setError(undefined);
    try {
      setSnapshot(await api.colabStartGpu(options));
    } catch (e) {
      setError(e);
    }
  }

  async function stop() {
    setError(undefined);
    try {
      setSnapshot(await api.colabStopGpu());
    } catch (e) {
      setError(e);
    }
  }

  async function reconnect() {
    setError(undefined);
    try {
      setSnapshot(await api.colabReconnectTunnel());
    } catch (e) {
      setError(e);
    }
  }

  async function setIdleStop(minutes: ColabIdleMinutes) {
    setError(undefined);
    try {
      setSnapshot(await api.colabSetIdleStop(minutes));
    } catch (e) {
      setError(e);
    }
  }

  return { gpu, now, billing, error, start, stop, reconnect, setIdleStop };
}

export type ColabRuntimeController = ReturnType<typeof useColabRuntime>;
