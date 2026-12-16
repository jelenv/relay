import { shell } from "electron";
import {
  claudeInVsCodeUrl,
  codexInVsCodeUrl,
} from "../../shared/terminal-sessions";
import { idSchema } from "../../shared/validation";
import { focusVsCodeFolder, reloadVsCodeWindow } from "../vscode-bridge";
import { takes, type ApiContext } from "./context";

/** A thread's agent conversation, opened in the agent's own editor extension. */
export function agentAppHandlers(ctx: ApiContext) {
  const { projectChats } = ctx;
  return {
    openThreadInVsCode: takes([idSchema], async (id) => {
      // Let go of the session here first so VS Code can carry it on cleanly.
      const handOver = await projectChats.sessionControls.handOverToVsCode(id);
      if (handOver.provider === "codex") {
        await shell.openExternal(codexInVsCodeUrl(handOver.sessionId));
        return;
      }
      // An already-open Claude tab keeps its old process in memory and won't
      // show turns Relay wrote until VS Code reloads it.
      if (handOver.needsReloadFirst) {
        await reloadVsCodeWindow(handOver.folder, undefined, {
          openExternal: (url) => shell.openExternal(url),
          checkState: handOver.isClaudeOpen
            ? async () => ((await handOver.isClaudeOpen!()) ? "held" : "clear")
            : undefined,
        }).catch(() => {});
      } else {
        // Focus the project's window so Claude Code's URI handler looks in the right folder.
        await focusVsCodeFolder(handOver.folder).catch(() => {});
      }
      await shell.openExternal(claudeInVsCodeUrl(handOver.sessionId));
    }),
    catchUpFromVsCode: takes([idSchema], (id) =>
      projectChats.sessionControls.catchUpFromVsCode(id),
    ),
    reloadVsCodeForThread: takes([idSchema], async (id) => {
      const target = await projectChats.sessionControls.vsCodeReloadTarget(id);
      const result = await reloadVsCodeWindow(
        target.folder,
        target.codexThread,
        {
          openExternal: (url) => shell.openExternal(url),
          codexHomes: target.codexHomes,
          checkState: target.checkState,
        },
      );
      if (result.lockReleased)
        await projectChats.sessionControls.clearVsCodeHeld(id);
      return result;
    }),
  };
}
