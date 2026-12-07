import { describe, expect, it, vi } from "vitest";

vi.mock("../../lib/api", () => ({ api: {} }));

import {
  SESSION_MS,
  WEEK_MS,
  type ProviderUsage,
} from "../../../shared/provider-usage";
import { headroom } from "./AccountBars";

describe("headroom", () => {
  it("uses the best Antigravity pool so one spent pool does not mark the account out", () => {
    const onePoolSpent: ProviderUsage = {
      provider: "antigravity",
      message: null,
      windows: [
        {
          id: "gemini-5h",
          label: "Gemini · 5h",
          kind: "session",
          usedPercent: 10,
          resetsAt: null,
          periodMs: SESSION_MS,
        },
        {
          id: "gemini-weekly",
          label: "Gemini · Weekly",
          kind: "weekly",
          usedPercent: 25,
          resetsAt: null,
          periodMs: WEEK_MS,
        },
        {
          id: "3p-5h",
          label: "Claude & GPT · 5h",
          kind: "session",
          usedPercent: 100,
          resetsAt: null,
          periodMs: SESSION_MS,
        },
      ],
    };

    expect(headroom(onePoolSpent)).toBe(75);

    const bothPoolsSpent: ProviderUsage = {
      ...onePoolSpent,
      windows: onePoolSpent.windows.map((w) => ({ ...w, usedPercent: 100 })),
    };
    expect(headroom(bothPoolsSpent)).toBe(0);
  });
});
