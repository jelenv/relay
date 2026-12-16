import { memo, useState } from "react";
import type { AgentProvider } from "../../../shared/agents";
import type { ChatSummary } from "../../../shared/projects";
import { opensInVsCode } from "../../../shared/terminal-sessions";
import { errorMessage } from "../../../shared/error-message";
import { api } from "../../lib/api";
import { fileSetting } from "../../lib/settings-file";
import { VsCodeMark } from "../../ui/BrandIcons";
import "../handoff/waiting-strip.css";

/** Whether every Codex thread offers Continue in VS Code above its composer; off unless asked for. Kept in settings.json. */
const codexLink = fileSetting<boolean>({
  path: ["threads", "openInVsCode"],
  parse: (saved) => saved === true,
  serialize: (on) => (on ? true : undefined),
});

export const useCodexVsCodeLink = codexLink.use;
export const setCodexVsCodeLink = codexLink.set;

/**
 * Opens the thread's Codex conversation in VS Code, letting go of it here
 * first. VS Code's chat list shows a new one only after a reload, but a link
 * opens it straight away.
 */
export function OpenInVsCode({
  chatId,
  logo = false,
  label = "Open in VS Code",
}: {
  chatId: string;
  logo?: boolean;
  label?: string;
}) {
  const [failed, setFailed] = useState<string>();
  const open = () => {
    setFailed(undefined);
    api
      .openThreadInVsCode(chatId)
      .catch((e: unknown) => setFailed(errorMessage(e)));
  };
  return (
    <button type="button" className="text-button" title={failed} onClick={open}>
      {logo && <VsCodeMark size={13} />}
      {failed ? "Couldn't open VS Code" : label}
    </button>
  );
}

/**
 * Continue in VS Code at the right of the composer's row: always shown on
 * threads already linked to VS Code (the origin divider scrolls out of sight),
 * and on every Codex or Claude thread when Settings ask for it.
 */
export const ThreadVsCodeLink = memo(function ThreadVsCodeLink({
  chat,
  agent,
}: {
  chat?: Pick<
    ChatSummary,
    | "id"
    | "fromTerminal"
    | "hasCodexSession"
    | "hasClaudeSession"
    | "openedInVsCode"
  >;
  agent?: AgentProvider;
}) {
  const on = useCodexVsCodeLink();
  if (!chat?.id) return null;
  const hasSession = !!chat.hasCodexSession || !!chat.hasClaudeSession;
  const linked = opensInVsCode(chat) || (!!chat.openedInVsCode && hasSession);
  const optedIn =
    on &&
    ((agent === "codex" && !!chat.hasCodexSession) ||
      (agent === "claude" && !!chat.hasClaudeSession));
  if (!linked && !optedIn) return null;
  return (
    <span className="thread-vscode-link">
      <OpenInVsCode chatId={chat.id} label="Continue in VS Code" logo />
    </span>
  );
});

type ReloadNotice =
  | { kind: "idle" }
  | { kind: "reloading" }
  | { kind: "approve" }
  | { kind: "manual" }
  | { kind: "error"; message: string };

function lockStripDetail(notice: ReloadNotice, isClaude: boolean) {
  switch (notice.kind) {
    case "reloading":
      return "reloading VS Code…";
    case "approve":
      return 'allow "Relay VS Code Bridge" in VS Code (check "Do not ask me again")';
    case "manual":
      return isClaude
        ? "close its tab or run Developer: Reload Window in VS Code"
        : "run Developer: Reload Window there before sending here";
    case "error":
      return notice.message;
    default:
      return isClaude
        ? "you can send here; reload VS Code to see new turns there"
        : "reload it before sending here";
  }
}

/**
 * Quiet reminder above the composer when VS Code may still hold the thread
 * open (Codex's writer lock, or a live Claude Code tab), with a one-click
 * reload button backed by Relay's tiny VS Code helper extension.
 */
export function VsCodeLockStrip({
  chat,
}: {
  chat: Pick<
    ChatSummary,
    | "id"
    | "updated"
    | "vsCodeHeld"
    | "running"
    | "provider"
    | "fromTerminal"
    | "hasClaudeSession"
    | "hasCodexSession"
  >;
}) {
  const key = `${chat.id}:${chat.updated}`;
  const [dismissedKey, setDismissedKey] = useState<string>();
  const [notice, setNotice] = useState<{ key: string; state: ReloadNotice }>({
    key,
    state: { kind: "idle" },
  });
  if (!chat.vsCodeHeld || chat.running || dismissedKey === key) return null;
  const active = notice.key === key ? notice.state : { kind: "idle" as const };
  const busy = active.kind === "reloading";
  const isClaude =
    (chat.provider ?? chat.fromTerminal?.provider) === "claude" ||
    (!!chat.hasClaudeSession && !chat.hasCodexSession);

  const reload = () => {
    setNotice({ key, state: { kind: "reloading" } });
    api
      .reloadVsCodeForThread(chat.id)
      .then((result) => {
        if (result.lockReleased) {
          setDismissedKey(key);
          return;
        }
        setNotice({
          key,
          state: { kind: result.installed ? "approve" : "manual" },
        });
      })
      .catch((e: unknown) =>
        setNotice({
          key,
          state: { kind: "error", message: errorMessage(e) },
        }),
      );
  };

  return (
    <div className="waiting-strip settled" role="status">
      <div className="waiting-strip-head">
        <VsCodeMark size={14} />
        <span className="waiting-strip-text">
          <b>Thread is open in VS Code</b>
          <span> · {lockStripDetail(active, isClaude)}</span>
        </span>
        <button
          type="button"
          className="primary-action"
          disabled={busy}
          onClick={reload}
        >
          {busy ? "Reloading…" : "Reload VS Code"}
        </button>
        <button type="button" onClick={() => setDismissedKey(key)}>
          Dismiss
        </button>
      </div>
    </div>
  );
}
