import { UsageDial } from "../agents/UsageDial";
import {
  antigravityPoolForWindow,
  metersForModel,
  presentWindow,
  type ProviderUsage,
  type UsageKind,
  type UsageMeter,
} from "../../../shared/provider-usage";

export const meters = (usage: ProviderUsage | undefined, now = Date.now()) =>
  usage?.windows.map((w) => presentWindow(w, now, usage.activeHours)) ?? [];

/**
 * What's left before limits stop the account; null while unknown. For
 * providers with independent model pools (Antigravity), takes the best pool's
 * headroom so one spent pool doesn't mark the whole account out.
 */
export function headroom(usage: ProviderUsage | undefined) {
  if (!usage?.windows.length) return null;
  const all = meters(usage);
  if (usage.provider === "antigravity") {
    const byPool = new Map<string, number>();
    for (const meter of all) {
      const pool = antigravityPoolForWindow(meter.id)?.name;
      if (!pool) return Math.min(...all.map((m) => m.leftPercent));
      const prev = byPool.get(pool);
      byPool.set(
        pool,
        prev === undefined
          ? meter.leftPercent
          : Math.min(prev, meter.leftPercent),
      );
    }
    if (byPool.size >= 2) return Math.max(...byPool.values());
  }
  return Math.min(...all.map((m) => m.leftPercent));
}

/** An account's reported limits as thin bars. */
export function AccountBars({
  usage,
  resets,
}: {
  usage: ProviderUsage | undefined;
  /** Shows when each one resets. */
  resets?: boolean;
}) {
  if (!usage) return <span className="account-bars-status">Checking…</span>;
  if (!usage.windows.length)
    return (
      <span className="account-bars-status">
        {usage.message ?? "No usage limits reported"}
      </span>
    );
  return (
    <span
      className="account-bars"
      data-grouped={usage.windows.some((w) => w.id) || undefined}
    >
      {meters(usage).map((meter) => (
        <AccountBar
          key={meter.id ?? meter.kind}
          meter={meter}
          resets={resets}
        />
      ))}
    </span>
  );
}

const shortKinds: Record<UsageKind, string> = {
  session: "5h",
  weekly: "Week",
  monthly: "Month",
};

function AccountBar({
  meter,
  resets,
}: {
  meter: UsageMeter;
  resets?: boolean;
}) {
  return (
    <span className="account-bar" data-pace={meter.pace}>
      <span className="account-bar-top">
        <span>{meter.id ? meter.label : shortKinds[meter.kind]}</span>
        <span className="account-bar-left">{meter.leftPercent}% left</span>
      </span>
      <span
        className="account-bar-track"
        role="progressbar"
        aria-label={`${meter.label} usage left`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={meter.leftPercent}
      >
        <span style={{ width: `${meter.leftPercent}%` }} />
      </span>
      {resets && meter.resetLabel && <small>{meter.resetLabel}</small>}
    </span>
  );
}

/** The rings, as the composer's usage control draws them. */
export function AccountDial({ usage }: { usage: ProviderUsage | undefined }) {
  const active = usage ? metersForModel(usage.provider, meters(usage)) : [];
  return <UsageDial meters={active} />;
}
