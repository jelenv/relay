import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { tapSteps, type TapId } from "../../shared/trackpad";

/** Native executables must be outside ASAR, including when their caller is bundled inside it. */
const packagedHelper = () =>
  join(__dirname, "trackpad-taps").replace(
    /app\.asar([\\/])/,
    "app.asar.unpacked$1",
  );

/** Specs run on a real computer, whose trackpad stays still: they name a stand-in to test taps. */
const helperHere = () =>
  process.env.RELAY_TEST_DATA
    ? process.env.RELAY_TEST_TRACKPAD
    : packagedHelper();

/** Longer than any pattern; a motor that hangs doesn't keep a process around. */
const timeoutMs = 5000;

/** One run of the helper, until it exits or is stopped. */
interface HelperRun {
  succeeded: Promise<boolean>;
  stop(): void;
}

/**
 * Starts the helper as the leader of a process group of its own, so stopping
 * it also stops anything it started; a signal to the leader alone would leave
 * those running after Relay is gone.
 */
function runHelper(helper: string, args: string[]): HelperRun {
  const child = spawn(helper, args, { detached: true, stdio: "ignore" });
  const stop = () => stopGroup(child);
  const timeout = setTimeout(stop, timeoutMs);
  const succeeded = new Promise<boolean>((resolve) => {
    child.once("error", () => resolve(false));
    child.once("exit", (code) => resolve(code === 0));
  }).finally(() => clearTimeout(timeout));
  return { succeeded, stop };
}

function stopGroup(child: ChildProcess) {
  const running = child.exitCode === null && child.signalCode === null;
  // Once the leader is gone its pid may be reused, so its group isn't ours to signal.
  if (!running || child.pid === undefined) return;
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    // It exited between the check and the signal.
  }
}

/** Drives the trackpad through its helper; without one it does nothing. */
export class Trackpad {
  private playing: HelperRun | undefined;

  constructor(private helper: string | undefined = helperHere()) {}

  private get usable() {
    return (
      process.platform === "darwin" && !!this.helper && existsSync(this.helper)
    );
  }

  /** Asked afresh every time: a Magic Trackpad comes and goes. */
  async available() {
    if (!this.usable) return false;
    return runHelper(this.helper!, ["--check"]).succeeded;
  }

  /** Plays the pattern, cutting off one still playing. */
  tap(id: TapId, strength: number) {
    if (!this.usable) return;
    this.stop();
    const steps = tapSteps(id).map((s) =>
      [s.hz, s.ms, s.level.toFixed(3), s.wait].join(":"),
    );
    // A failed tap has nobody to tell: the trackpad may just be unplugged.
    this.playing = runHelper(this.helper!, [String(strength), ...steps]);
  }

  /** Cuts off the pattern playing, if any. */
  stop() {
    this.playing?.stop();
    this.playing = undefined;
  }
}

/** The one motor, shared by the API and the menubar so a new tap cuts off the last. */
export const trackpad = new Trackpad();

// The helper would outlive Relay otherwise: both the desktop and the headless
// Relay quit through here, however they were asked to.
process.once("exit", () => trackpad.stop());
