import { describe, expect, it, vi } from "vitest";
import { BatteryWatch, parsePmset, parseWin32Battery } from "./battery";

describe("parsePmset", () => {
  it("reads a laptop running on its battery", () => {
    const text = `Now drawing from 'Battery Power'
 -InternalBattery-0 (id=25624675)\t62%; discharging; 3:12 remaining present: true`;
    expect(parsePmset(text)).toEqual({ onBattery: true, percent: 62 });
  });

  it("reads a plugged-in laptop", () => {
    const text = `Now drawing from 'AC Power'
 -InternalBattery-0 (id=25624675)\t100%; charged; 0:00 remaining present: true`;
    expect(parsePmset(text)).toEqual({ onBattery: false, percent: 100 });
  });

  it("finds no battery in a desktop Mac", () => {
    expect(parsePmset("Now drawing from 'AC Power'\n")).toBeUndefined();
  });

  it("ignores a connected UPS's percent", () => {
    const text = `Now drawing from 'AC Power'
 -CP1500PFCLCD (id=1234)\t100%; charging present: true`;
    expect(parsePmset(text)).toBeUndefined();
  });
});

describe("parseWin32Battery", () => {
  it("reads a discharging battery", () => {
    expect(parseWin32Battery("41 1\r\n")).toEqual({
      onBattery: true,
      percent: 41,
    });
  });

  it("counts charging and AC statuses as plugged in", () => {
    expect(parseWin32Battery("80 2")?.onBattery).toBe(false);
    expect(parseWin32Battery("80 6")?.onBattery).toBe(false);
  });

  it("finds no battery in a desktop PC", () => {
    expect(parseWin32Battery("\r\n")).toBeUndefined();
  });
});

describe("BatteryWatch", () => {
  it("reads at most once a minute however often it is asked", async () => {
    let now = 0;
    const read = vi.fn(async () => ({ onBattery: true, percent: 50 }));
    const watch = new BatteryWatch(read, () => now);
    expect(watch.current()).toBeUndefined();
    await vi.waitFor(() =>
      expect(watch.current()).toEqual({ onBattery: true, percent: 50 }),
    );
    now = 30_000;
    watch.current();
    expect(read).toHaveBeenCalledTimes(1);
    now = 61_000;
    watch.current();
    expect(read).toHaveBeenCalledTimes(2);
  });
});
