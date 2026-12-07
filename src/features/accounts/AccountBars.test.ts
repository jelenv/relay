import { describe, expect, it, vi } from "vitest";

vi.mock("../../lib/api", () => ({ api: {} }));

import {
  SESSION_MS,
  WEEK_MS,
  type ProviderUsage,
} from "../../../shared/provider-usage";
import { headroom } from "./AccountBars";

const win = (id: string, kind: "session" | "weekly", usedPercent: number) => ({
  id,
  kind,
  usedPercent,
  resetsAt: null,
  periodMs: kind === "session" ? SESSION_MS : WEEK_MS,
});

describe("headroom", () => {
  it("uses the best Antigravity pool so one spent pool does not mark the account out", () => {
    const usage: ProviderUsage = {
      provider: "antigravity",
      message: null,
      windows: [
        win("gemini-5h", "session", 10),
        win("gemini-weekly", "weekly", 25),
        win("3p-5h", "session", 100),
      ],
    };
    expect(headroom(usage)).toBe(75);
    expect(
      headroom({
        ...usage,
        windows: usage.windows.map((w) => ({ ...w, usedPercent: 100 })),
      }),
    ).toBe(0);
  });
});
