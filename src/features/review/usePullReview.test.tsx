// @vitest-environment happy-dom
import { expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { emptyProgress, type Account } from "../../../shared/types";
import { api } from "../../lib/api";
import { usePullSelection } from "./usePullSelection";
import { usePullReview } from "./usePullReview";

vi.mock("../../lib/api", () => ({
  api: {
    pull: vi.fn(),
    progress: vi.fn(),
    saveProgress: vi.fn(),
    files: vi.fn(),
    triageState: vi.fn(),
  },
}));

vi.mock("../checks/useProjectChecks", () => ({ useProjectChecks: () => ({}) }));

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

it("resolves saved refs without a server to the account and shares their cache with explicit refs", async () => {
  const account: Account = {
    id: "gitea-account",
    server: "https://gitea.example.invalid",
    user: { id: 1, login: "me" },
    persistent: true,
  };
  const ref = { owner: "team", name: "repo", number: 7 };
  vi.mocked(api.pull).mockResolvedValue({
    ...ref,
    head: { sha: "head" },
    merge_base: "base",
    state: "open",
  } as never);
  vi.mocked(api.progress).mockResolvedValue(emptyProgress());
  vi.mocked(api.files).mockResolvedValue({ items: [], nextPage: null });
  vi.mocked(api.triageState).mockResolvedValue(null);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  const root = createRoot(document.createElement("div"));
  let selection!: ReturnType<typeof usePullSelection>;
  let review!: ReturnType<typeof usePullReview>;
  function Probe() {
    selection = usePullSelection(ref, null, false);
    review = usePullReview(selection, account, () => {});
    return null;
  }
  const settled = async () =>
    vi.waitFor(async () => {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(review.pull.isSuccess).toBe(true);
      expect(review.progress.initial.isSuccess).toBe(true);
    });
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <Probe />
        </QueryClientProvider>,
      ),
    );
    await settled();
    expect(api.pull).toHaveBeenCalledWith({ ...ref, server: account.server });
    expect(review.pull.data?.server).toBe(account.server);
    await act(async () => {
      selection.select({ ...ref, server: account.server });
    });
    await settled();
    expect(api.progress).toHaveBeenCalledTimes(1);
    expect(
      client.getQueriesData({ queryKey: ["progress"] }).map(([key]) => key),
    ).toEqual([["progress", account.server, "team", "repo", 7]]);
  } finally {
    await act(async () => root.unmount());
    client.clear();
  }
});

it("lists every changed file when a saved analysis lacks some", async () => {
  const changed = (filename: string) => ({
    filename,
    status: "modified",
    additions: 1,
    deletions: 0,
    changes: 1,
  });
  const account: Account = {
    id: "account",
    server: "https://git.example.invalid",
    user: { id: 1, login: "me" },
    persistent: true,
  };
  const ref = {
    owner: "team",
    name: "repo",
    number: 8,
    server: account.server,
  };
  vi.mocked(api.pull).mockResolvedValue({
    ...ref,
    head: { sha: "head" },
    merge_base: "base",
    state: "open",
    changed_files: 2,
  } as never);
  vi.mocked(api.progress).mockResolvedValue(emptyProgress());
  vi.mocked(api.files).mockResolvedValue({
    items: [changed("a.ts"), changed("deleted.ts")],
    nextPage: null,
  });
  vi.mocked(api.triageState).mockResolvedValue({
    revision: "base:head",
    status: "complete",
    result: { files: [changed("a.ts")], groups: [], ordinary: {} },
  } as never);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  const root = createRoot(document.createElement("div"));
  let review!: ReturnType<typeof usePullReview>;
  function Probe() {
    review = usePullReview(
      usePullSelection(ref, null, false),
      account,
      () => {},
    );
    return null;
  }
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <Probe />
        </QueryClientProvider>,
      ),
    );
    await vi.waitFor(async () => {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      expect(review.triage.result).toBeDefined();
      expect(review.files.all.map((f) => f.filename)).toEqual([
        "a.ts",
        "deleted.ts",
      ]);
    });
  } finally {
    await act(async () => root.unmount());
    client.clear();
  }
});
