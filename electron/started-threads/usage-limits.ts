// usage_limits: each agent's plan limits on the accounts a thread uses.
import { pinnedAccount } from "../../shared/agent-accounts";
import { usageProviders, type UsageProvider } from "../../shared/agents";
import { resetsIn, type ProviderUsage } from "../../shared/provider-usage";
import type { ProjectChat } from "../../shared/projects";
import { addTokens, noTokens, type UsageTokens } from "../../shared/usage";
import { localTime } from "./tool-output";

export type ReadUsage = (
  provider: UsageProvider,
  force: boolean,
  account?: string,
) => Promise<ProviderUsage>;

/** Only count requests reported on this conversation's own answers, including the live one. */
function codexThread(caller: ProjectChat) {
  type Model = { model: string | null; fast: boolean | null };
  const totals = new Map<string, Model & { tokens: UsageTokens }>();
  let active: Model | null = null;
  for (const message of caller.messages) {
    if (message.role !== "assistant" || message.provider !== "codex") continue;
    if (message.parentId || message.side) continue;
    const model = message.model?.name || null;
    const fast = message.model ? !!message.model.fast : null;
    if (message.status === "streaming") active = { model, fast };
    if (!message.tokens) continue;
    const key = JSON.stringify([model, fast]);
    const previous = totals.get(key)?.tokens ?? noTokens();
    totals.set(key, {
      model,
      fast,
      tokens: addTokens(previous, message.tokens),
    });
  }
  return { active, recordedTokensByModel: [...totals.values()] };
}

/** A balance can change from other threads too. Missing or exhausted credits have no spendable reading. */
function codexBudget(caller: ProjectChat, { credits }: ProviderUsage) {
  return {
    checkedAt: localTime(Date.now()),
    credits: {
      scope: "account",
      balance: credits && !credits.unlimited ? credits.balance : null,
      unlimited: credits?.unlimited ?? null,
    },
    thread: codexThread(caller),
  };
}

/** Each agent's limits on the accounts the calling thread uses. */
export function usageLimits(caller: ProjectChat, readUsage: ReadUsage) {
  const now = Date.now();
  return Promise.all(
    usageProviders.map(async (agent) => {
      const account = pinnedAccount(caller.accounts, agent);
      // A budget check needs a fresh balance even within the usage strip's cache interval.
      const usage = await readUsage(agent, agent === "codex", account);
      return {
        agent,
        ...(account ? { account } : {}),
        ...Object.fromEntries(
          usage.windows.map((w) => [
            w.id ?? w.kind,
            {
              ...(w.label ? { label: w.label } : {}),
              usedPercent: Math.round(w.usedPercent),
              ...(w.resetsAt
                ? {
                    resetsAt: localTime(w.resetsAt),
                    resetsIn: resetsIn(w.resetsAt, now),
                  }
                : {}),
            },
          ]),
        ),
        ...(agent === "codex" ? codexBudget(caller, usage) : {}),
        ...(usage.message ? { note: usage.message } : {}),
      };
    }),
  );
}
