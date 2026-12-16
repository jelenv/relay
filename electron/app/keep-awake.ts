// A sleeping computer drops off Tailscale, and a phone can't wake it again, so
// Relay keeps it from idling to sleep: always while plugged in, and on battery
// while it has work going or a paired device may call. The screen still turns
// off and locks; closing the lid still sleeps it.
import { powerMonitor, powerSaveBlocker } from "electron";
import type { ChildProcess } from "node:child_process";
import { readBattery } from "../platform/battery";
import { holdWindowsAwake } from "../platform/windows-awake";

/** Below this, on battery, the computer may sleep, so a forgotten one doesn't run flat. */
export const batteryFloor = 20;
const batteryEvery = 2 * 60_000;

export interface Power {
  hold(): number;
  release(id: number): void;
  onBattery(): boolean;
  /** Percent left, or undefined where Relay can't read it. */
  batteryLevel(): Promise<number | undefined>;
}

export class KeepAwake {
  private held?: number;
  private level?: { percent: number | undefined; at: number };
  private checking = Promise.resolve();

  constructor(
    private wants: {
      /** The user's setting. */
      enabled: () => boolean;
      /** Work going, or a paired device that may call: worth battery. */
      busy: () => boolean;
    },
    private power: Power = electronPower(),
    private now = () => Date.now(),
  ) {}

  refresh() {
    this.checking = this.checking.then(async () => {
      const keep =
        this.wants.enabled() &&
        (!this.power.onBattery() ||
          (this.wants.busy() && !(await this.flat())));
      if (keep && this.held === undefined) this.held = this.power.hold();
      if (!keep && this.held !== undefined) {
        this.power.release(this.held);
        this.held = undefined;
      }
    });
    // Callers don't wait for it, and one failed check mustn't stop the next.
    this.checking = this.checking.catch((e) =>
      console.warn("Keep awake: checking power failed:", e),
    );
    return this.checking;
  }

  dispose() {
    if (this.held !== undefined) this.power.release(this.held);
    this.held = undefined;
  }

  private async flat() {
    if (!this.level || this.now() - this.level.at > batteryEvery)
      this.level = {
        percent: await this.power.batteryLevel().catch(() => undefined),
        at: this.now(),
      };
    return (
      this.level.percent !== undefined && this.level.percent < batteryFloor
    );
  }
}

function electronPower(): Power {
  if (process.platform === "win32") {
    const held = new Map<number, ChildProcess>();
    let next = 1;
    return {
      hold() {
        const id = next++;
        const child = holdWindowsAwake();
        child.on("error", () => held.delete(id));
        held.set(id, child);
        return id;
      },
      release(id) {
        held.get(id)?.kill();
        held.delete(id);
      },
      onBattery: () => powerMonitor.isOnBatteryPower(),
      batteryLevel,
    };
  }
  return {
    // On macOS an assertion against idle sleep alone, as `caffeinate -i` takes.
    hold: () => powerSaveBlocker.start("prevent-app-suspension"),
    release: (id) => powerSaveBlocker.stop(id),
    onBattery: () => powerMonitor.isOnBatteryPower(),
    batteryLevel,
  };
}

async function batteryLevel() {
  return (await readBattery())?.percent;
}
