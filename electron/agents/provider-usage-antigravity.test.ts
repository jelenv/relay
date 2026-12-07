import { beforeEach, describe, expect, it, vi } from "vitest";
import { SESSION_MS, type ProviderUsage } from "../../shared/provider-usage";

const readAntigravityUsage = vi.fn<() => Promise<ProviderUsage>>();

vi.mock("./antigravity/usage", () => ({
  readAntigravityUsage: () => readAntigravityUsage(),
}));

const { clearProviderUsage, readProviderUsage } =
  await import("./provider-usage");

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

describe("antigravity provider usage cache", () => {
  it("caches readings, forces refresh on demand, and discards late in-flight reads after sign-in/out", async () => {
    readAntigravityUsage.mockResolvedValueOnce(sample(10));
    const first = await readProviderUsage("antigravity");
    const cached = await readProviderUsage("antigravity");
    expect(first.windows[0]?.usedPercent).toBe(10);
    expect(cached.windows[0]?.usedPercent).toBe(10);
    expect(readAntigravityUsage).toHaveBeenCalledTimes(1);

    // An in-flight read started under an earlier login must not poison the cache after clearProviderUsage.
    let resolveStale!: (value: ProviderUsage) => void;
    readAntigravityUsage.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveStale = resolve;
      }),
    );
    const stalePromise = readProviderUsage("antigravity", true);

    clearProviderUsage("antigravity");
    readAntigravityUsage.mockResolvedValueOnce(sample(40));
    const freshPromise = readProviderUsage("antigravity");

    resolveStale(sample(99));
    await stalePromise;
    const fresh = await freshPromise;
    expect(fresh.windows[0]?.usedPercent).toBe(40);

    // Subsequent read hits the fresh cache (40), not the late stale read (99).
    const after = await readProviderUsage("antigravity");
    expect(after.windows[0]?.usedPercent).toBe(40);
    expect(readAntigravityUsage).toHaveBeenCalledTimes(3);
  });
});
