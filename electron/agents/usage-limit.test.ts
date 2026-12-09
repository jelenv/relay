import { beforeEach, describe, expect, it, vi } from "vitest";
import { SESSION_MS, WEEK_MS } from "../../shared/provider-usage";
import { readProviderUsage } from "./provider-usage";
import { usageResetsAt } from "./usage-limit";

vi.mock("./provider-usage", () => ({ readProviderUsage: vi.fn() }));

const geminiReset = Date.parse("2026-12-09T12:00:00Z");
const thirdPartyReset = Date.parse("2026-12-13T12:00:00Z");

describe("usageResetsAt", () => {
  beforeEach(() => {
    vi.mocked(readProviderUsage).mockResolvedValue({
      provider: "antigravity",
      message: null,
      windows: [
        {
          id: "gemini-5h",
          kind: "session",
          usedPercent: 100,
          resetsAt: geminiReset,
          periodMs: SESSION_MS,
        },
        {
          id: "3p-weekly",
          kind: "weekly",
          usedPercent: 100,
          resetsAt: thirdPartyReset,
          periodMs: WEEK_MS,
        },
      ],
    });
  });

  it("waits only for the pool that caps the answer's model", async () => {
    expect(await usageResetsAt("antigravity", "default", "Gemini 4 Neon")).toBe(
      geminiReset,
    );
    expect(
      await usageResetsAt("antigravity", "default", "Claude Opus 5.5"),
    ).toBe(thirdPartyReset);
  });

  it("waits for every spent window when the model isn't known", async () => {
    expect(await usageResetsAt("antigravity", "default")).toBe(thirdPartyReset);
  });
});
