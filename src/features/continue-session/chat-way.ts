import { fileSetting } from "../../lib/settings-file";

/**
 * How `/resume` carries on a Codex chat from VS Code: in a copy of it, or the
 * chat itself. Kept in settings.json; /resume offers only that way.
 */
export type ChatWay = "copy" | "original";

const vsCodeCodexChats = fileSetting<ChatWay>({
  path: ["resume", "vscodeCodexChats"],
  parse: (saved) => (saved === "copy" ? "copy" : "original"),
  serialize: (way) => (way === "original" ? undefined : way),
});

export const useVsCodeCodexChats = vsCodeCodexChats.use;
export const setVsCodeCodexChats = vsCodeCodexChats.set;
