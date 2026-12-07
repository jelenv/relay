// "Room left now": each signed-in account's limits as columns, the one with
// the most room lit, and Codex's saved resets under them. The words and picks
// live here; RoomLeft draws them.
import {
  agentName,
  reportsUsage,
  type UsageProvider,
} from "../../../../shared/agents";
import type {
  AccountProvider,
  AgentAccount,
} from "../../../../shared/agent-accounts";
import {
  presentWindow,
  SESSION_MS,
  WEEK_MS,
  type ProviderUsage,
  type SavedResets,
  type UsageMeter,
  type UsageWindow,
} from "../../../../shared/provider-usage";
import { dayLabel } from "../format";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** Under this much left on any limit, a saved reset is worth offering loudly. */
const LOW_PERCENT = 20;

export type RoomTank = { window: UsageWindow; meter: UsageMeter };

export type RoomAccount = {
  /** Unique across split model pools of the same account. */
  key: string;
  provider: AccountProvider & UsageProvider;
  id: string;
  name: string;
  /** Independent pool name when an account's limits are split into columns. */
  pool?: string;
  /** Shortest limit first. */
  tanks: RoomTank[];
  resets: SavedResets | null;
};

/**
 * Splits windows into independent model pools when a provider reports two or
 * more named pools (such as Antigravity's Gemini and Claude & GPT buckets).
 */
function splitPools(windows: readonly UsageWindow[]) {
  const byPool = new Map<string, UsageWindow[]>();
  for (const window of windows) {
    const split = window.label?.indexOf(" · ") ?? -1;
    if (split <= 0) return null;
    const pool = window.label!.slice(0, split).trim();
    if (!pool) return null;
    const list = byPool.get(pool);
    if (list) list.push(window);
    else byPool.set(pool, [window]);
  }
  return byPool.size >= 2 ? [...byPool.entries()] : null;
}

function toTanks(
  windows: readonly UsageWindow[],
  now: number,
  activeHours: ProviderUsage["activeHours"],
): RoomTank[] {
  return [...windows]
    .sort((x, y) => x.periodMs - y.periodMs)
    .map((window) => ({
      window,
      meter: presentWindow(window, now, activeHours),
    }));
}

/** Signed-in accounts that report limits, in Settings' order. */
export function roomAccounts(
  accounts: readonly AgentAccount[],
  usageOf: (
    provider: RoomAccount["provider"],
    id: string,
  ) => ProviderUsage | undefined,
  now: number,
): RoomAccount[] {
  const signedIn = accounts.filter((a) => a.signedIn);
  return signedIn.flatMap((a) => {
    if (!reportsUsage(a.provider)) return [];
    const usage = usageOf(a.provider, a.id);
    if (!usage?.windows.length) return [];
    // One account per agent goes by the agent's name; "Default" says nothing.
    const several =
      signedIn.filter((b) => b.provider === a.provider).length > 1;
    const pools =
      a.provider === "antigravity" ? splitPools(usage.windows) : null;
    if (pools) {
      return pools.map(([pool, windows], index) => ({
        key: `${a.provider}:${a.id}:${pool}`,
        provider: a.provider,
        id: a.id,
        name: several ? `${a.label} · ${pool}` : pool,
        pool,
        tanks: toTanks(windows, now, usage.activeHours),
        resets: index === 0 ? (usage.resets ?? null) : null,
      }));
    }
    return [
      {
        key: `${a.provider}:${a.id}`,
        provider: a.provider,
        id: a.id,
        name: several ? a.label : agentName(a.provider),
        tanks: toTanks(usage.windows, now, usage.activeHours),
        resets: usage.resets ?? null,
      },
    ];
  });
}

const near = (a: number, b: number, slack: number) => Math.abs(a - b) <= slack;

/** The column's label: "5h", "Week", "Month". */
export function windowName(periodMs: number) {
  if (near(periodMs, SESSION_MS, MINUTE)) return "5h";
  if (near(periodMs, WEEK_MS, HOUR)) return "Week";
  const days = Math.round(periodMs / DAY);
  if (days >= 28 && days <= 31) return "Month";
  return days >= 1 ? `${days}d` : `${Math.round(periodMs / HOUR)}h`;
}

/** The same, written out for the readout: "5 hours". */
export function windowTitle(periodMs: number) {
  const short = windowName(periodMs);
  if (short === "5h") return "5 hours";
  if (/^\d+d$/.test(short)) return `${parseInt(short)} days`;
  if (/^\d+h$/.test(short)) return `${parseInt(short)} hours`;
  return short;
}

/** What's left before any of its limits stops the account. */
export const leftOf = (a: RoomAccount) =>
  Math.min(...a.tanks.map((t) => t.meter.leftPercent));

/** The account with the most room; the first of a tie. */
export function roomiest(accounts: readonly RoomAccount[]) {
  return accounts.reduce<RoomAccount | undefined>(
    (best, a) => (!best || leftOf(a) > leftOf(best) ? a : best),
    undefined,
  );
}

export const isLow = (a: RoomAccount) => leftOf(a) < LOW_PERCENT;

const time = (at: number) =>
  new Date(at).toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
  });

/** "18:00" today, "Sun 17:20" this week, "Oct 31" further out. */
export function when(at: number, now: number) {
  if (new Date(at).toDateString() === new Date(now).toDateString())
    return time(at);
  if (at - now < 6 * DAY)
    return `${new Date(at).toLocaleDateString("en-US", { weekday: "short" })} ${time(at)}`;
  return dayLabel(at);
}

/** The label for one tank, omitting a pool prefix the column already names. */
export function tankTitle(t: RoomTank, pool?: string) {
  const redundantPool = !!pool && t.window.label?.startsWith(`${pool} · `);
  return redundantPool
    ? windowTitle(t.window.periodMs)
    : (t.window.label ?? windowTitle(t.window.periodMs));
}

/** The hover readout for one column. */
export function tankWords(t: RoomTank, now: number, pool?: string) {
  const { leftPercent, limitLabel } = t.meter;
  const at = t.window.resetsAt;
  return {
    title: tankTitle(t, pool),
    left: `${leftPercent}% left`,
    end:
      at == null
        ? null
        : leftPercent === 0
          ? `back at ${when(at, now)}`
          : `resets ${when(at, now)}`,
    // "Out in ~7h" → "runs out in ~7h at this pace".
    pace: limitLabel?.startsWith("Out")
      ? `${limitLabel.replace(/^Out/, "runs out")} at this pace`
      : null,
  };
}
