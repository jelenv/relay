import { useCallback, useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { helperOn } from "../../../shared/settings";
import {
  isAnalyzing,
  notedPaths,
  type TriageResult,
  type TriageState,
} from "../../../shared/triage";
import type { Progress, Pull, PullRef } from "../../../shared/types";
import { api } from "../../lib/api";
import { useAISettings } from "../agents/useAISettings";
import { openGroups } from "./review-order";
import { usePoll } from "../../lib/poll";

const NO_PATHS: string[] = [];

const resultFor = (state: TriageState | null | undefined, revision: string) =>
  state?.revision === revision ? state.result : undefined;

/**
 * The files an analysis lists, when that's all of them: one saved by an older
 * Relay can lack some the PR changes.
 */
function completeFiles(
  result: TriageResult | undefined,
  pull: Pull | undefined,
) {
  const changed = pull?.changed_files;
  const missesSome = changed != null && result?.files.length !== changed;
  return missesSome ? undefined : result?.files;
}

/**
 * Grouping a PR's files by the change they make together: the analysis,
 * starting and cancelling it, and its groups without the files that have
 * notes, drafts or open comments. `plain` shows the flat list instead, as
 * it always does while grouping is off in Settings.
 */
export function useReviewTriage(
  selected: PullRef | null,
  pull: Pull | undefined,
  revision: string,
  restoring: boolean,
  progress: Progress,
) {
  const poll = usePoll();
  const qc = useQueryClient();
  const on = helperOn(useAISettings().data, "grouping");
  const key = ["triage", selected, revision];
  const triage = useQuery({
    queryKey: key,
    queryFn: () => api.triageState(selected!, pull!.head.sha, pull!.merge_base),
    enabled: !!pull && !restoring,
    refetchInterval: (query) =>
      poll(isAnalyzing(query.state.data) ? 600 : false),
  });
  const [busy, setBusy] = useState(false),
    [error, setError] = useState<unknown>(),
    [plain, setPlain] = useState(false),
    [reported, setReported] = useState<{ scope: string; paths: string[] }>();
  // Reported with the PR and revision they are for, so what a comments hook
  // reports on mounting alongside a switch isn't taken for the old one's.
  const scope = JSON.stringify([selected, revision]);
  const commentPaths = reported?.scope === scope ? reported.paths : NO_PATHS;
  const setCommentPaths = useCallback(
    (paths: string[]) => setReported({ scope, paths }),
    [scope],
  );
  const result = resultFor(triage.data, revision);
  const groups = useMemo(
    () =>
      openGroups(
        result?.groups ?? [],
        new Set([...commentPaths, ...notedPaths(progress, revision)]),
      ),
    [result, commentPaths, progress.drafts, progress.marks, revision],
  );
  useEffect(() => {
    setError(undefined);
  }, [revision, selected]);
  const start = async () => {
    if (!pull || !selected) return;
    setBusy(true);
    setError(undefined);
    try {
      const state = await api.startTriage(
        selected,
        pull.head.sha,
        pull.merge_base,
      );
      qc.setQueryData(key, state);
      setPlain(false);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };
  const cancel = async () => {
    if (!pull || !selected) return;
    try {
      await api.cancelTriage(selected, pull.head.sha, pull.merge_base);
      await triage.refetch();
    } catch (e) {
      setError(e);
    }
  };
  return {
    query: triage,
    /** The analysis of this revision, once there is one. */
    result,
    listed: completeFiles(result, pull),
    groups,
    busy,
    error,
    start,
    cancel,
    /** Grouping is on in Settings, so it can be started. */
    on,
    plain: plain || !on,
    setPlain,
    /** Files with unresolved line comments, which stay out of groups. */
    commentPaths,
    setCommentPaths,
  };
}

export type ReviewTriage = ReturnType<typeof useReviewTriage>;
