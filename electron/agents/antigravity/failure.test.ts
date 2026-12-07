import { expect, it } from "vitest";
import {
  antigravityFailure,
  antigravityRefusal,
  antigravityResetAt,
} from "./failure";

const NOW = Date.UTC(2026, 11, 7, 12, 0, 0);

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

it("classifies quota errors and refusals as usageLimit with their reset time", () => {
  const resetsIn = antigravityFailure(
    "⚠ RESOURCE_EXHAUSTED (code 429): Individual quota reached. Resets in 4m42s.",
    false,
    NOW,
  );
  expect(resetsIn).toMatchObject({
    kind: "usageLimit",
    provider: "antigravity",
    resetsAt: NOW + (4 * 60 + 42) * 1000,
  });

  const refusal = antigravityRefusal(
    "Individual quota reached. Resets in 1h30m.",
    NOW,
  );
  expect(refusal).toMatchObject({
    kind: "usageLimit",
    provider: "antigravity",
    message: "Antigravity hit its usage limit.",
    resetsAt: NOW + 90 * 60_000,
  });
  expect(antigravityRefusal("", NOW)).toMatchObject({
    kind: "usageLimit",
    provider: "antigravity",
    resetsAt: undefined,
  });
});

it("extracts reset times from Go-map details, HTTP JSON bodies, and Resets in messages", () => {
  const target = "2026-11-09T01:05:00Z";
  const jsonBody = (metadata: Record<string, string>, compact = false) => {
    const payload = {
      error: {
        code: 429,
        status: "RESOURCE_EXHAUSTED",
        details: [
          {
            "@type": "type.googleapis.com/google.rpc.ErrorInfo",
            reason: "QUOTA_EXHAUSTED",
            metadata,
          },
          {
            "@type": "type.googleapis.com/google.rpc.RetryInfo",
            retryDelay: "42s",
          },
        ],
      },
    };
    return compact ? JSON.stringify(payload) : JSON.stringify(payload, null, 2);
  };

  // Valid timestamp beats quotaResetDelay; invalid timestamp falls back to quotaResetDelay, which beats retryDelay.
  expect(
    antigravityResetAt(
      `Details: [map[retryDelay:42s] map[metadata:map[quotaResetDelay:3600s quotaResetTimeStamp:${target}] reason:QUOTA_EXHAUSTED]]`,
      NOW,
    ),
  ).toBe(Date.parse(target));
  expect(
    antigravityResetAt(
      "Details: [map[retryDelay:42s] map[metadata:map[quotaResetDelay:3600s quotaResetTimeStamp:soon] reason:QUOTA_EXHAUSTED]]",
      NOW,
    ),
  ).toBe(NOW + 3_600_000);

  for (const compact of [false, true]) {
    expect(
      antigravityResetAt(
        jsonBody(
          { quotaResetDelay: "3600s", quotaResetTimeStamp: target },
          compact,
        ),
        NOW,
      ),
    ).toBe(Date.parse(target));
    expect(
      antigravityResetAt(jsonBody({ quotaResetDelay: "3600s" }, compact), NOW),
    ).toBe(NOW + 3_600_000);
    expect(antigravityResetAt(jsonBody({}, compact), NOW)).toBe(NOW + 42_000);
  }
});
