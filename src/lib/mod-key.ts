/** App shortcuts pair with ⌘ on macOS and with Ctrl on Linux and Windows. */
const platform =
  typeof navigator !== "undefined" && typeof navigator.platform === "string"
    ? navigator.platform
    : "";

export const mac = platform.startsWith("Mac");
export const windows = platform.startsWith("Win");

/** A shortcut's label as this platform types it. */
export const keys = (onMac: string, elsewhere: string) =>
  mac ? onMac : elsewhere;

/** What this platform calls its file browser. */
export const fileManager = mac
  ? "Finder"
  : windows
    ? "Explorer"
    : "file manager";

export const revealLabel = `Show in ${fileManager}`;

/** Where deleted files wait to be put back. */
export const trashName = windows ? "Recycle Bin" : "Trash";
