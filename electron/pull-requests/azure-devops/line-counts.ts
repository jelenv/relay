import type { ChangedFile, Repo } from "../../../shared/types";
import { ApiError } from "../host";
import type { AzureDevOps } from "./client";
import {
  azurePath,
  lineCounts,
  sha,
  type AzIteration,
  type AzLineBlock,
} from "./shapes";

/** File diffs are only served as a preview; without the flag Azure refuses them. */
const FILE_DIFFS_VERSION = "api-version=7.1-preview.1";

/** Fills in each file's added and removed lines, which the change list doesn't carry. */
export async function countLines(
  azure: AzureDevOps,
  r: Repo,
  at: AzIteration,
  files: ChangedFile[],
  signal?: AbortSignal,
) {
  for (let i = 0; i < files.length; i += 50) {
    const batch = files.slice(i, i + 50);
    try {
      const { data } = await azure.request<{
        value: {
          path: string | null;
          originalPath?: string;
          lineDiffBlocks?: AzLineBlock[];
        }[];
      }>(`${azure.repoPath(r)}/filediffs?${FILE_DIFFS_VERSION}`, {
        method: "POST",
        signal,
        body: {
          baseVersionCommit: sha(at.commonRefCommit),
          targetVersionCommit: sha(at.sourceRefCommit),
          // Azure fails the whole batch when a file names a side it lacks,
          // so an added file sends no originalPath and a deleted one no path.
          fileDiffParams: batch.map((f) => ({
            ...(f.status !== "deleted" && { path: azurePath(f.filename) }),
            ...(f.status !== "added" && {
              originalPath: azurePath(f.previous_filename ?? f.filename),
            }),
          })),
        },
      });
      for (const diff of data.value) {
        const path = diff.path ?? diff.originalPath;
        const file = batch.find((f) => azurePath(f.filename) === path);
        if (file) Object.assign(file, lineCounts(diff.lineDiffBlocks ?? []));
      }
    } catch (e) {
      // The counts are a nicety; the list stands without them.
      if (signal?.aborted || (e instanceof ApiError && e.status === 401))
        throw e;
    }
  }
}
