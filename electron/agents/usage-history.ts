// Keeps each account's usage readings on disk so the week's forecast can
// learn when someone actually works. Nothing is kept until main points it at
// a file.
import { readFile } from "node:fs/promises";
import type { ProviderUsage } from "../../shared/provider-usage";
import {
  activeHours,
  addSample,
  type ActiveHours,
  type UsageSample,
} from "../../shared/usage-history";
import { writeFileAtomic } from "../util/atomic-write";

/** By provider for its usual sign-in, `provider:account` for another account. */
type History = Partial<Record<string, UsageSample[]>>;

let path: string | null = null;
let history: Promise<History> | null = null;
let writing = Promise.resolve();

export function keepUsageHistory(file: string) {
  path = file;
  history = null;
}

function load(): Promise<History> {
  history ??= readFile(path!, "utf8")
    .then((text) => JSON.parse(text) as History)
    .catch(() => ({}));
  return history;
}

/** Adds this reading to the record and returns the learned working hours. */
export async function recordUsage(
  usage: ProviderUsage,
  key: string = usage.provider,
): Promise<ActiveHours | null> {
  if (!path) return null;
  const all = await load();
  const before = all[key] ?? [];
  // Sum across independent plan pools so activity in any pool is learned.
  const sumKind = (kind: "session" | "weekly") => {
    const matching = usage.windows.filter((w) => !w.model && w.kind === kind);
    return matching.length
      ? matching.reduce((total, w) => total + w.usedPercent, 0)
      : null;
  };
  const samples = usage.windows.length
    ? addSample(before, {
        at: Date.now(),
        session: sumKind("session"),
        weekly: sumKind("weekly"),
      })
    : before;
  if (samples !== before) {
    all[key] = samples;
    const file = path;
    const text = JSON.stringify(all);
    writing = writing
      .then(async () => {
        await writeFileAtomic(file, text);
      })
      .catch(() => {});
  }
  return activeHours(samples);
}
