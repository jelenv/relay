import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Trackpad } from ".";

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe.skipIf(process.platform !== "darwin")("Trackpad", () => {
  let dir: string;
  let made: Trackpad[];

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "relay-trackpad-"));
    made = [];
  });

  // A helper still playing when the test ends would outlive it.
  afterEach(async () => {
    for (const trackpad of made) trackpad.stop();
    await rm(dir, { recursive: true, force: true });
  });

  function trackpadWith(path: string) {
    const trackpad = new Trackpad(path);
    made.push(trackpad);
    return trackpad;
  }

  async function helper(script: string) {
    const path = join(dir, "trackpad-taps");
    await writeFile(path, `#!/bin/sh\n${script}\n`);
    await chmod(path, 0o700);
    return path;
  }

  const calls = () => readFile(join(dir, "calls"), "utf8").catch(() => "");

  it("hands the helper the strength and the pattern's steps", async () => {
    const path = await helper(`echo "$@" >> '${dir}/calls'`);
    trackpadWith(path).tap("thud", 0.4);
    await expect.poll(calls).toBe("0.4 70:60:1.000:70 50:90:0.500:90\n");
  });

  it("cuts off a pattern still playing", async () => {
    // Plays for a while, but ends on its own should nobody cut it off.
    const path = await helper(
      `trap 'echo cut >> "${dir}/calls"; exit' TERM\necho start >> '${dir}/calls'\nsleep 2 & wait`,
    );
    const trackpad = trackpadWith(path);
    trackpad.tap("purr", 1);
    await expect.poll(calls).toBe("start\n");
    trackpad.tap("thud", 1);
    await expect.poll(calls).toContain("cut");
  });

  it("stops what the helper started along with it", async () => {
    const path = await helper(
      `sleep 3 &\necho $! > '${dir}/child'\necho $$ > '${dir}/helper'\nwait`,
    );
    const trackpad = trackpadWith(path);
    trackpad.tap("purr", 1);
    const pid = async (name: string) =>
      Number(await readFile(join(dir, name), "utf8").catch(() => 0));
    await expect.poll(() => pid("child")).toBeGreaterThan(0);
    await expect.poll(() => pid("helper")).toBeGreaterThan(0);
    const [child, helperPid] = [await pid("child"), await pid("helper")];
    trackpad.stop();
    // Well before the child would end on its own.
    const soon = { timeout: 1000 };
    await expect.poll(() => alive(child), soon).toBe(false);
    await expect.poll(() => alive(helperPid), soon).toBe(false);
  });

  it("is unavailable when the helper finds no motor, or isn't there", async () => {
    expect(await trackpadWith(await helper("exit 0")).available()).toBe(true);
    expect(await trackpadWith(await helper("exit 1")).available()).toBe(false);
    const missing = trackpadWith(join(dir, "missing"));
    expect(await missing.available()).toBe(false);
    expect(() => missing.tap("purr", 1)).not.toThrow();
  });
});
