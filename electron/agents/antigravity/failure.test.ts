import { afterEach, expect, it, vi } from "vitest";
import { antigravityFailure, antigravityRefusal } from "./failure";

const NOW = Date.UTC(2026, 11, 7, 12, 0, 0);

afterEach(() => vi.useRealTimers());

it("tells an error from Google from an answer about one", () => {
  expect(
    antigravityFailure(
      "⚠ INVALID_ARGUMENT (code 400): * tools[0].enum[0]: cannot be empty\n* more",
    ),
  ).toBe(
    "INVALID_ARGUMENT (code 400): * tools[0].enum[0]: cannot be empty\n* more",
  );
  expect(
    antigravityFailure("The log says ⚠ INVALID_ARGUMENT (code 400): bad enum."),
  ).toBeUndefined();
  expect(antigravityFailure("⚠ Back up first.")).toBeUndefined();
});

it("classifies quota errors and refusals as usageLimit with parsed reset times", () => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  const target = "2026-12-07T13:05:00Z";
  const past = "2026-11-09T01:05:00Z";
  const jsonError = (metadata: Record<string, string>, compact = false) => {
    const body = {
      error: {
        code: 429,
        status: "RESOURCE_EXHAUSTED",
        details: [
          { reason: "QUOTA_EXHAUSTED", metadata },
          { retryDelay: "42s" },
        ],
      },
    };
    return `⚠ RESOURCE_EXHAUSTED (code 429): Quota exhausted.\n${compact ? JSON.stringify(body) : JSON.stringify(body, null, 2)}`;
  };

  const cases: [string, number | undefined][] = [
    [
      "⚠ RESOURCE_EXHAUSTED (code 429): Individual quota reached. Resets in 4m42s.",
      NOW + (4 * 60 + 42) * 1000,
    ],
    [
      `⚠ RESOURCE_EXHAUSTED (code 429): Details: [map[retryDelay:42s] map[metadata:map[quotaResetDelay:3600s quotaResetTimeStamp:${target}] reason:QUOTA_EXHAUSTED]]`,
      Date.parse(target),
    ],
    [
      "⚠ RESOURCE_EXHAUSTED (code 429): Details: [map[retryDelay:42s] map[metadata:map[quotaResetDelay:3600s quotaResetTimeStamp:soon] reason:QUOTA_EXHAUSTED]]",
      NOW + 3_600_000,
    ],
    [
      jsonError({ quotaResetDelay: "3600s", quotaResetTimeStamp: target }),
      Date.parse(target),
    ],
    [jsonError({ quotaResetDelay: "3600s" }, true), NOW + 3_600_000],
    // A stale timestamp gives way to the delay beside it.
    [
      jsonError({ quotaResetDelay: "3600s", quotaResetTimeStamp: past }),
      NOW + 3_600_000,
    ],
    // A spent quota's RetryInfo is not its reset, but the stated one is.
    [jsonError({}, true), undefined],
    [
      "⚠ RESOURCE_EXHAUSTED (code 429): Quota reached. Resets in 1h. Details: [map[retryDelay:42s]]",
      NOW + 3_600_000,
    ],
    // A plain rate limit lifts after its RetryInfo delay.
    [
      "⚠ RESOURCE_EXHAUSTED (code 429): Details: [map[retryDelay:42s] map[reason:RATE_LIMIT_EXCEEDED]]",
      NOW + 42_000,
    ],
  ];
  for (const [text, resetsAt] of cases) {
    expect(antigravityFailure(text)).toMatchObject({
      kind: "usageLimit",
      provider: "antigravity",
      resetsAt,
    });
  }

  expect(
    antigravityRefusal("Individual quota reached. Resets in 1h30m."),
  ).toMatchObject({
    kind: "usageLimit",
    provider: "antigravity",
    message: "Antigravity hit its usage limit.",
    resetsAt: NOW + 90 * 60_000,
  });
});

it("leaves a refusal that says nothing about the quota to the generic error", () => {
  expect(antigravityRefusal("")).toBeUndefined();
  expect(antigravityRefusal("I can't help with that.")).toBeUndefined();
});
