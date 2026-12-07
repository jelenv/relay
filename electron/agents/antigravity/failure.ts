import { usageLimitError } from "../errors";

// Details arrive as a Go map (`reason:QUOTA_EXHAUSTED`) or an HTTP JSON body (`"reason": "QUOTA_EXHAUSTED"`).
const QUOTA_EXHAUSTED = /\breason"?\s*:\s*"?QUOTA_EXHAUSTED\b/;
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T/;
const RESET_TIMESTAMP = /\bquotaResetTimeStamp"?\s*:\s*"?([^\s\]",}]+)/;
const GO_DURATION = "(?:\\d+(?:\\.\\d+)?(?:ns|us|µs|μs|ms|h|m|s))+";

const RESET_DELAY = new RegExp(
  `\\bquotaResetDelay"?\\s*:\\s*"?(${GO_DURATION})(?=[\\s\\]",}]|$)`,
);

// google.rpc.RetryInfo, which plain rate limits carry instead of a quota reset.
const RETRY_DELAY = new RegExp(
  `\\bretryDelay"?\\s*:\\s*"?(${GO_DURATION})(?=[\\s\\]",}]|$)`,
);

// Antigravity 1.5 may state the reset only in the message: "... Resets in 4m42s.".
const RESETS_IN = new RegExp(`\\bResets in (${GO_DURATION})(?!\\w|\\.\\d)`);
const GO_DURATION_PART = /(\d+(?:\.\d+)?)(ns|us|µs|μs|ms|h|m|s)/g;

const GO_DURATION_UNIT_MS: Record<string, number> = {
  ns: 1e-6,
  us: 1e-3,
  µs: 1e-3,
  μs: 1e-3,
  ms: 1,
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
};

function parseGoDurationMs(raw: string): number | undefined {
  let total = 0;
  for (const [, amount, unit] of raw.matchAll(GO_DURATION_PART))
    total += Number(amount) * (GO_DURATION_UNIT_MS[unit!] ?? 0);
  return total > 0 && Number.isFinite(total) ? total : undefined;
}

/**
 * When an Antigravity quota or rate-limit error says the limit lifts (epoch ms),
 * from Go-map metadata, an HTTP JSON body, or a "Resets in …" message.
 */
export function antigravityResetAt(
  text: string,
  now = Date.now(),
): number | undefined {
  const rawTimestamp = RESET_TIMESTAMP.exec(text)?.[1];
  if (rawTimestamp && ISO_TIMESTAMP.test(rawTimestamp)) {
    const parsed = Date.parse(rawTimestamp);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  for (const pattern of [RESET_DELAY, RETRY_DELAY, RESETS_IN]) {
    const rawDelay = pattern.exec(text)?.[1];
    const delayMs = rawDelay ? parseGoDurationMs(rawDelay) : undefined;
    if (delayMs !== undefined) return Math.round(now + delayMs);
  }
  return undefined;
}

/**
 * What went wrong, when an answer is only the CLI passing on an error from
 * Google: "⚠ INVALID_ARGUMENT (code 400): …". It ends the turn as if it went
 * well; quota errors become a `usageLimit` error so Relay can resume on reset.
 */
export function antigravityFailure(
  answer: string,
  _hadCalls = false,
  now = Date.now(),
): Error | string | undefined {
  const match = /^⚠\uFE0F?\s*(([A-Z_]+) \(code (\d+)\): .+)/s.exec(
    answer.trim(),
  );
  if (!match) return undefined;
  const [, detail, status, code] = match;
  const quotaHit =
    status === "RESOURCE_EXHAUSTED" ||
    code === "429" ||
    QUOTA_EXHAUSTED.test(detail!);
  if (quotaHit)
    return usageLimitError(
      "antigravity",
      `Antigravity: ${detail}`,
      antigravityResetAt(detail!, now),
    );
  return detail;
}

/** Antigravity maps Google's `QUOTA_EXHAUSTED` stop reason to ACP `refusal`. */
export function antigravityRefusal(answer: string, now = Date.now()) {
  return usageLimitError(
    "antigravity",
    "Antigravity hit its usage limit.",
    antigravityResetAt(answer, now),
  );
}
