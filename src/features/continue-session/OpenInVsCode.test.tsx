// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { FromTerminal } from "../../../shared/terminal-sessions";
import { api } from "../../lib/api";
import {
  setCodexVsCodeLink,
  ThreadVsCodeLink,
  VsCodeLockStrip,
} from "./OpenInVsCode";

vi.mock("../../lib/api", () => ({
  api: {
    openThreadInVsCode: vi.fn(async () => {}),
    reloadVsCodeForThread: vi.fn(async () => ({
      installed: false,
      lockReleased: true,
    })),
  },
}));

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  act(() => setCodexVsCodeLink(false));
});

const show = (
  agent: "codex" | "claude",
  chatId?: string,
  hasCodexSession = true,
  fromTerminal?: FromTerminal,
  openedInVsCode?: true,
  hasClaudeSession?: true,
) =>
  act(() =>
    root.render(
      <ThreadVsCodeLink
        chat={
          chatId
            ? {
                id: chatId,
                ...(hasCodexSession ? { hasCodexSession: true } : {}),
                ...(hasClaudeSession ? { hasClaudeSession: true } : {}),
                ...(fromTerminal ? { fromTerminal } : {}),
                ...(openedInVsCode ? { openedInVsCode } : {}),
              }
            : undefined
        }
        agent={agent}
      />,
    ),
  );

it("offers Continue in VS Code above the composer on VS Code-linked threads and when Settings ask for it", () => {
  show("codex", "t1");
  expect(container.textContent).toBe("");
  // VS Code-origin threads always show it, even when the global setting is off.
  show("codex", "t1", true, {
    provider: "codex",
    session: "s1",
    how: "resumed",
    open: false,
    vscode: true,
    through: "m1",
  });
  expect(container.textContent).toBe("Continue in VS Code");
  expect(container.querySelector("svg")).not.toBeNull();
  // Threads previously handed over to VS Code keep the button too.
  show("codex", "t1", true, undefined, true);
  expect(container.textContent).toBe("Continue in VS Code");
  // Ordinary Codex threads only show it when Settings ask for it and a session exists.
  act(() => setCodexVsCodeLink(true));
  show("codex", "t1");
  expect(container.textContent).toBe("Continue in VS Code");
  show("codex", "t1", false);
  expect(container.textContent).toBe("");
  // Claude VS Code original chats show the button; ordinary Claude chats show it when opted in and a session exists.
  show("claude", "t1", false, {
    provider: "claude",
    session: "c1",
    how: "resumed",
    open: false,
    vscode: true,
    through: "m1",
  });
  expect(container.textContent).toBe("Continue in VS Code");
  show("claude", "t1", false, undefined, undefined, true);
  expect(container.textContent).toBe("Continue in VS Code");
  show("claude", "t1", true);
  expect(container.textContent).toBe("");
  act(() => setCodexVsCodeLink(false));
  show("claude", "t1", false, undefined, true, true);
  expect(container.textContent).toBe("Continue in VS Code");
  // No thread yet: nothing to open.
  show("codex");
  expect(container.textContent).toBe("");
});

it("uses Claude-specific hint text on VsCodeLockStrip for VS Code and Relay-started Claude threads", () => {
  act(() =>
    root.render(
      <VsCodeLockStrip
        chat={{
          id: "t1",
          updated: 10,
          vsCodeHeld: true,
          fromTerminal: {
            provider: "claude",
            session: "c1",
            how: "resumed",
            open: true,
            vscode: true,
            through: "m1",
          },
        }}
      />,
    ),
  );
  expect(container.textContent).toContain(
    "you can send here; reload VS Code to see new turns there",
  );
  act(() =>
    root.render(
      <VsCodeLockStrip
        chat={{
          id: "t2",
          updated: 20,
          vsCodeHeld: true,
          provider: "claude",
          hasClaudeSession: true,
        }}
      />,
    ),
  );
  expect(container.textContent).toContain(
    "you can send here; reload VS Code to see new turns there",
  );
});

it("opens the thread in VS Code", async () => {
  act(() => setCodexVsCodeLink(true));
  show("codex", "t1");
  await act(async () => container.querySelector("button")!.click());
  expect(api.openThreadInVsCode).toHaveBeenCalledWith("t1");
});

it("warns about VS Code's writer lock while held and not running, lets you reload or dismiss it", async () => {
  act(() =>
    root.render(
      <VsCodeLockStrip chat={{ id: "t1", updated: 10, vsCodeHeld: true }} />,
    ),
  );
  expect(container.textContent).toContain("Thread is open in VS Code");
  const buttons = () => [...container.querySelectorAll("button")];
  const button = (label: string) =>
    buttons().find((b) => b.textContent === label)!;

  // First-time install before URI approval shows the approval hint.
  vi.mocked(api.reloadVsCodeForThread).mockResolvedValueOnce({
    installed: true,
    lockReleased: false,
  });
  await act(async () => button("Reload VS Code").click());
  expect(api.reloadVsCodeForThread).toHaveBeenCalledWith("t1");
  expect(container.textContent).toContain("Relay VS Code Bridge");

  // Once the lock releases, the strip hides immediately.
  vi.mocked(api.reloadVsCodeForThread).mockResolvedValueOnce({
    installed: false,
    lockReleased: true,
  });
  await act(async () => button("Reload VS Code").click());
  expect(container.textContent).toBe("");

  // A new VS Code update brings the notice back; Dismiss hides it; running hides it.
  act(() =>
    root.render(
      <VsCodeLockStrip chat={{ id: "t1", updated: 20, vsCodeHeld: true }} />,
    ),
  );
  expect(container.textContent).toContain("Thread is open in VS Code");
  act(() => button("Dismiss").click());
  expect(container.textContent).toBe("");

  act(() =>
    root.render(
      <VsCodeLockStrip
        chat={{ id: "t1", updated: 30, vsCodeHeld: true, running: true }}
      />,
    ),
  );
  expect(container.textContent).toBe("");
});
