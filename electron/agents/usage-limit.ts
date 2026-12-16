import { reportsUsage, type AgentProvider } from "../../shared/agents";
import { metersForModel } from "../../shared/provider-usage";
import { readProviderUsage } from "./provider-usage";

/** Agents report reset times in seconds or milliseconds; Relay keeps ms. */
export function resetMs(at: number | null | undefined): number | undefined {
  if (at == null || !Number.isFinite(at) || at <= 0) return;
  return at < 1e12 ? at * 1000 : at;
}

/** With several windows spent, the last to lift: the earlier ones still leave it blocked. */
export function latestReset(times: (number | null | undefined)[]) {
  const known = times.filter((t): t is number => t != null);
  return known.length ? Math.max(...known) : undefined;
}

/**
 * When the account's spent window lifts, read fresh from its usage meters.
 * With the answer's model known, only the windows that cap that model count:
 * Antigravity's Gemini and Claude & GPT pools run out on their own.
 */
export async function usageResetsAt(
  provider: AgentProvider,
  account?: string,
  model?: string,
): Promise<number | undefined> {
  if (!reportsUsage(provider)) return;
  const { windows } = await readProviderUsage(provider, true, account);
  const capping = model
    ? metersForModel(provider, windows, { id: model })
    : windows;
  return latestReset(
    capping.filter((w) => w.usedPercent >= 99.5).map((w) => w.resetsAt),
  );
}
