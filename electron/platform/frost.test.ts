import { afterEach, describe, expect, it, vi } from "vitest";
import { frostAvailable, setFrost, windowsFrostMaterial } from "./frost";

describe("frostAvailable", () => {
  it("is there on macOS and from Windows 11 22H2 on", () => {
    expect(frostAvailable("darwin", "15.1.0")).toBe(true);
    expect(frostAvailable("win32", "10.0.22621")).toBe(true);
    expect(frostAvailable("win32", "10.0.26200")).toBe(true);
  });

  it("isn't on Windows 10, the first Windows 11 or Linux", () => {
    expect(frostAvailable("win32", "10.0.19045")).toBe(false);
    expect(frostAvailable("win32", "10.0.22000")).toBe(false);
    expect(frostAvailable("linux", "6.8.0")).toBe(false);
  });
});

describe("setFrost", () => {
  const realPlatform = process.platform;
  const realSystemVersion = process.getSystemVersion;

  afterEach(() => {
    Object.defineProperty(process, "platform", { value: realPlatform });
    process.getSystemVersion = realSystemVersion;
  });

  it("uses Mica Alt (tabbed) on Windows 11 22H2+ and clears it when turned off", () => {
    Object.defineProperty(process, "platform", { value: "win32" });
    process.getSystemVersion = () => "10.0.26200";
    const win = {
      setBackgroundColor: vi.fn(),
      setBackgroundMaterial: vi.fn(),
    };

    setFrost(win as never, true, "#f6f6f6");
    expect(win.setBackgroundColor).toHaveBeenCalledWith("#00000000");
    expect(win.setBackgroundMaterial).toHaveBeenCalledWith(
      windowsFrostMaterial,
    );
    expect(windowsFrostMaterial).toBe("tabbed");

    setFrost(win as never, false, "#f6f6f6");
    expect(win.setBackgroundColor).toHaveBeenLastCalledWith("#f6f6f6");
    expect(win.setBackgroundMaterial).toHaveBeenLastCalledWith("none");
  });
});
