import { useEffect, useRef, useState } from "react";
import type {
  ColabSetupState,
  ColabSignInAttempt,
} from "../../../shared/colab-gpu";
import { api } from "../../lib/api";

interface BusyRunner {
  run: (label: string, task: () => Promise<void>) => Promise<void>;
  setSetup: (next: ColabSetupState) => void;
  setAttempt: (next: ColabSignInAttempt | undefined) => void;
  attempt: ColabSignInAttempt | undefined;
}

function buildColabActions({ run, setSetup, setAttempt, attempt }: BusyRunner) {
  return {
    install: () =>
      run("Installing…", async () => {
        setSetup(await api.colabInstallCli());
      }),

    startSignIn: () =>
      run("Starting sign-in…", async () => {
        const reply = await api.colabSignIn({ kind: "start" });
        if (reply.kind === "done") {
          setAttempt(undefined);
          setSetup(reply.setup);
          return;
        }
        setAttempt(reply.attempt);
        await api.openExternal(reply.attempt.url);
      }),

    completeSignIn: (code: string) =>
      run("Signing in…", async () => {
        if (!attempt) return;
        const reply = await api.colabSignIn({
          kind: "complete",
          attemptId: attempt.attemptId,
          code,
        });
        setAttempt(undefined);
        if (reply.kind === "done") setSetup(reply.setup);
      }),

    cancelSignIn: () =>
      run("Cancelling…", async () => {
        if (!attempt) return;
        const id = attempt.attemptId;
        setAttempt(undefined);
        const reply = await api.colabSignIn({ kind: "cancel", attemptId: id });
        if (reply.kind === "done") setSetup(reply.setup);
      }),

    signOut: () =>
      run("Signing out…", async () => {
        setAttempt(undefined);
        setSetup(await api.colabSignOut());
      }),
  };
}

/** Loads Google Colab CLI state lazily once the Labs disclosure opens. */
export function useColabSetup(expanded: boolean) {
  const [setup, setSetup] = useState<ColabSetupState>();
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState<unknown>();
  const [attempt, setAttempt] = useState<ColabSignInAttempt>();
  const attemptRef = useRef<ColabSignInAttempt | undefined>(undefined);
  attemptRef.current = attempt;

  async function refresh() {
    setLoading(true);
    setError(undefined);
    try {
      setSetup(await api.colabSetupStatus());
    } catch (e) {
      setError(e);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (expanded && !setup && !loading) void refresh();
  }, [expanded, setup, loading]);

  useEffect(() => {
    return () => {
      const open = attemptRef.current;
      if (open) {
        void api
          .colabSignIn({ kind: "cancel", attemptId: open.attemptId })
          .catch(() => {});
      }
    };
  }, []);

  async function run(label: string, task: () => Promise<void>) {
    setBusy(label);
    setError(undefined);
    try {
      await task();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(undefined);
    }
  }

  return {
    setup,
    loading,
    busy,
    error,
    attempt,
    refresh,
    ...buildColabActions({ run, setSetup, setAttempt, attempt }),
  };
}

export type ColabSetupController = ReturnType<typeof useColabSetup>;
