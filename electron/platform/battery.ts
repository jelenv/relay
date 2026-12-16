import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import type { ComputerPower } from "../../shared/remote";

const run = promisify(execFile);

/** The computer's own battery, or undefined on one without a battery or where Relay can't read it. */
export async function readBattery(): Promise<ComputerPower | undefined> {
  if (process.platform === "darwin") return macBattery();
  if (process.platform === "win32") return windowsBattery();
  if (process.platform === "linux") return linuxBattery();
  return undefined;
}

async function macBattery() {
  const { stdout } = await run("/usr/bin/pmset", ["-g", "batt"]);
  return parsePmset(stdout);
}

/** `pmset -g batt`: where the power comes from, then a line per battery. A desktop Mac lists none. */
export function parsePmset(text: string): ComputerPower | undefined {
  const percent = percentOf(text.match(/InternalBattery.*?(\d+)%/)?.[1]);
  if (percent === undefined) return undefined;
  return { onBattery: text.includes("'Battery Power'"), percent };
}

async function windowsBattery() {
  const { stdout } = await run(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      '$b = Get-CimInstance Win32_Battery | Select-Object -First 1; if ($b) { "$($b.EstimatedChargeRemaining) $($b.BatteryStatus)" }',
    ],
    { windowsHide: true },
  );
  return parseWin32Battery(stdout);
}

/** Win32_Battery's BatteryStatus values that mean it is running the computer. */
const dischargingStatuses = new Set([1, 4, 5]);

/** "<percent> <BatteryStatus>", or nothing on a computer without a battery. */
export function parseWin32Battery(text: string): ComputerPower | undefined {
  const [charge, status] = text.trim().split(/\s+/);
  const percent = percentOf(charge);
  if (percent === undefined) return undefined;
  return { onBattery: dischargingStatuses.has(Number(status)), percent };
}

async function linuxBattery() {
  const dir = "/sys/class/power_supply";
  const read = (supply: string, file: string) =>
    readFile(join(dir, supply, file), "utf8").then(
      (text) => text.trim(),
      () => undefined,
    );
  for (const supply of await readdir(dir)) {
    if ((await read(supply, "type")) !== "Battery") continue;
    // A wireless mouse's or keyboard's battery says "Device".
    if ((await read(supply, "scope")) === "Device") continue;
    const percent = percentOf(await read(supply, "capacity"));
    if (percent === undefined) continue;
    const onBattery = (await read(supply, "status")) === "Discharging";
    return { onBattery, percent };
  }
  return undefined;
}

function percentOf(text: string | undefined) {
  const value = Number(text?.trim());
  if (!text?.trim() || !Number.isFinite(value)) return undefined;
  return Math.max(0, Math.min(100, value));
}

const freshFor = 60_000;

/**
 * The battery as of the last minute, for every phone tick: reading it spawns
 * PowerShell on Windows, so it is read at most once a minute, and only while
 * something asks.
 */
export class BatteryWatch {
  private last?: ComputerPower;
  private readAt = -Infinity;
  private reading = false;

  constructor(
    private read = readBattery,
    private now = () => Date.now(),
  ) {}

  /** The last reading; a stale one starts a new read for the next caller. */
  current(): ComputerPower | undefined {
    if (!this.reading && this.now() - this.readAt > freshFor) {
      this.reading = true;
      this.readAt = this.now();
      this.read()
        .then((power) => (this.last = power))
        .catch(() => (this.last = undefined))
        .finally(() => (this.reading = false));
    }
    return this.last;
  }
}
