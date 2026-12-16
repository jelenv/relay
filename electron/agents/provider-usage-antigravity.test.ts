import { beforeEach, describe, expect, it, vi } from "vitest";
import { SESSION_MS, type ProviderUsage } from "../../shared/provider-usage";
import type { ApiContext } from "../api/context";

const readAntigravityUsage =
  vi.fn<(home: string, account: string) => Promise<ProviderUsage>>();

vi.mock("./antigravity/usage", () => ({
  readAntigravityUsage: (home: string, account: string) =>
    readAntigravityUsage(home, account),
  sweepAntigravityUsageTokens: async () => {},
}));

vi.mock("./accounts", () => ({
  accountHome: (_provider: string, account: string) => `/profiles/${account}`,
}));

const { clearProviderUsage, readProviderUsage } =
  await import("./provider-usage");
const { accountHandlers } = await import("../api/accounts");

const sample = (usedPercent: number): ProviderUsage => ({
  provider: "antigravity",
  message: null,
  windows: [
    {
      id: "gemini-5h",
      label: "Gemini · 5h",
      kind: "session",
      usedPercent,
      resetsAt: null,
      periodMs: SESSION_MS,
    },
  ],
});

beforeEach(() => {
  readAntigravityUsage.mockReset();
  clearProviderUsage("antigravity");
});

describe("antigravity usage caching and account lifecycle invalidation", () => {
  it("clears cached limits when accountHandlers removes an account or finishes sign-in, and discards late in-flight reads", async () => {
    let onSignedInListener: ((provider: string) => void) | undefined;
    const removed: [string, string][] = [];
    const handlers = accountHandlers({
      agentAccounts: {
        onSignedIn: (listener: (provider: string) => void) => {
          onSignedInListener = listener;
        },
        remove: async (provider: string, id: string) => {
          removed.push([provider, id]);
        },
      },
      agentUpdates: { check: async () => {} },
      projectChats: {},
    } as unknown as ApiContext);

    // Populate both "default" and "work" accounts.
    readAntigravityUsage
      .mockResolvedValueOnce(sample(10))
      .mockResolvedValueOnce(sample(25));
    expect(
      (await readProviderUsage("antigravity", false, "default")).windows[0]
        ?.usedPercent,
    ).toBe(10);
    expect(
      (await readProviderUsage("antigravity", false, "work")).windows[0]
        ?.usedPercent,
    ).toBe(25);
    expect(readAntigravityUsage).toHaveBeenCalledWith(
      "/profiles/default",
      "default",
    );
    expect(readAntigravityUsage).toHaveBeenCalledWith("/profiles/work", "work");

    // Removing "work" clears only "work", leaving "default" cached.
    await handlers.removeAgentAccount(["antigravity", "work"]);
    expect(removed).toEqual([["antigravity", "work"]]);
    expect(
      (await readProviderUsage("antigravity", false, "default")).windows[0]
        ?.usedPercent,
    ).toBe(10);
    expect(readAntigravityUsage).toHaveBeenCalledTimes(2);

    // A late in-flight read started before sign-in must not poison the cache after onSignedIn fires.
    let resolveStale!: (value: ProviderUsage) => void;
    readAntigravityUsage.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveStale = resolve;
      }),
    );
    const stalePromise = readProviderUsage("antigravity", true, "default");

    onSignedInListener?.("antigravity");
    readAntigravityUsage.mockResolvedValueOnce(sample(40));
    const freshPromise = readProviderUsage("antigravity", false, "default");

    resolveStale(sample(99));
    await stalePromise;
    expect((await freshPromise).windows[0]?.usedPercent).toBe(40);
    expect(
      (await readProviderUsage("antigravity", false, "default")).windows[0]
        ?.usedPercent,
    ).toBe(40);
    expect(readAntigravityUsage).toHaveBeenCalledTimes(4);
  });
});
