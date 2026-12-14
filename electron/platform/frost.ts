import type { BrowserWindow } from "electron";

/** Windows 11 22H2, the first Windows that supports DWM backdrop materials. */
const firstBackdropBuild = 22621;

/**
 * Windows 11 backdrop for frosted glass: `tabbed` (Mica Alt) has the wide,
 * smooth blur and theme tint that matches macOS's sidebar vibrancy, whereas
 * `acrylic` bleeds blotchy wallpaper shapes through at sidebar opacities.
 */
export const windowsFrostMaterial = "tabbed" as const;

/**
 * Whether this computer can show the desktop blurred behind a clear window:
 * macOS's vibrancy, or Mica Alt from Windows 11 22H2 on. `systemVersion` is
 * `process.getSystemVersion()`, "10.0.26200" on Windows.
 */
export function frostAvailable(
  platform: NodeJS.Platform,
  systemVersion: string,
) {
  if (platform === "darwin") return true;
  if (platform !== "win32") return false;
  const build = Number(systemVersion.split(".")[2]);
  return build >= firstBackdropBuild;
}

export const frostHere = () =>
  frostAvailable(process.platform, process.getSystemVersion());

/**
 * Clears `win` so the frost shows through its page, or fills it with
 * `background`. macOS keeps its vibrancy on under the fill; Windows switches
 * its backdrop material off with it.
 */
export function setFrost(
  win: BrowserWindow,
  frosted: boolean,
  background: string,
) {
  win.setBackgroundColor(frosted ? "#00000000" : background);
  if (process.platform === "win32" && frostHere())
    win.setBackgroundMaterial(frosted ? windowsFrostMaterial : "none");
}
