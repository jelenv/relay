import { usageLimitError } from "../errors";

// Details arrive as a Go map (`reason:QUOTA_EXHAUSTED`) or an HTTP JSON body (`"reason": "QUOTA_EXHAUSTED"`).
const QUOTA_EXHAUSTED = /\breason"?\s*:\s*"?QUOTA_EXHAUSTED\b/;
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T/;
const RESET_TIMESTAMP = /\bquotaResetTimeStamp"?\s*:\s*"?([^\s\]",}]+)/;
const GO_DURATION = "(?:\\d+(?:\\.\\d+)?(?:ns|us|µs|μs|ms|h|m|s))+";

const QUOTA_RESET_DELAY = new RegExp(
  `\\bquotaResetDelay"?\\s*:\\s*"?(${GO_DURATION})(?=[\\s\\]",}]|$)`,
);

// Antigravity 1.5's "Resets in 4m42s." text.
const RESETS_IN = new RegExp(`\\bResets in (${GO_DURATION})(?!\\w|\\.\\d)`);

const RETRY_DELAY = new RegExp(
  `\\bretryDelay"?\\s*:\\s*"?(${GO_DURATION})(?=[\\s\\]",}]|$)`,
);

// Words Antigravity's quota refusals carry; a refusal without them is the model's own.
const QUOTA_WORDS =
  /\b(?:quota|usage limit|rate limit|RESOURCE_EXHAUSTED)\b|\bResets in\b/i;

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

/** A reset timestamp still ahead; one already past says nothing about when this quota lifts. */
function upcomingResetTimestamp(text: string): number | undefined {
  const raw = RESET_TIMESTAMP.exec(text)?.[1];
  if (!raw || !ISO_TIMESTAMP.test(raw)) return undefined;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) && parsed > Date.now() ? parsed : undefined;
}

function resetAfterDelay(text: string, pattern: RegExp): number | undefined {
  const raw = pattern.exec(text)?.[1];
  const delayMs = raw ? parseGoDurationMs(raw) : undefined;
  return delayMs === undefined ? undefined : Math.round(Date.now() + delayMs);
}

/**
 * When the quota lifts, from the most specific hint the error gives. A
 * RetryInfo delay is only how soon to try again: for a spent quota it can be
 * seconds while the reset is hours away, and resuming on it would just hit
 * the limit again, so it counts only for a plain rate limit.
 */
function resetAtFrom(text: string): number | undefined {
  const stated =
    upcomingResetTimestamp(text) ??
    resetAfterDelay(text, QUOTA_RESET_DELAY) ??
    resetAfterDelay(text, RESETS_IN);
  if (stated !== undefined || QUOTA_EXHAUSTED.test(text)) return stated;
  return resetAfterDelay(text, RETRY_DELAY);
}

/**
 * What went wrong, when an answer is only the CLI passing on an error from
 * Google: "⚠ INVALID_ARGUMENT (code 400): …". It ends the turn as if it went
 * well; quota errors become a `usageLimit` error so Relay can resume on reset.
 */
export function antigravityFailure(answer: string): Error | string | undefined {
  const match = /^⚠\uFE0F?\s*(([A-Z_]+) \(code (\d+)\): .+)/s.exec(
    answer.trim(),
  );
  if (!match) return undefined;
  const [, detail, status, code] = match;
  const quotaHit =
    status === "RESOURCE_EXHAUSTED" ||
    code === "429" ||
    QUOTA_EXHAUSTED.test(detail!);
  return quotaHit
    ? usageLimitError(
        "antigravity",
        `Antigravity: ${detail}`,
        resetAtFrom(detail!),
      )
    : detail;
}

/**
 * Antigravity maps Google's `QUOTA_EXHAUSTED` stop reason to ACP `refusal`,
 * but it has other stops (a content filter among them) that may end a turn the
 * same way, so only an answer that talks about the quota is a usage limit.
 */
export function antigravityRefusal(answer: string): Error | undefined {
  if (!QUOTA_WORDS.test(answer)) return undefined;
  return usageLimitError(
    "antigravity",
    "Antigravity hit its usage limit.",
    resetAtFrom(answer),
  );
}
