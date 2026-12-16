import { expect, it, vi } from "vitest";
import { shell } from "electron";
import { focusVsCodeFolder, reloadVsCodeWindow } from "../vscode-bridge";
import type { ApiContext } from "./context";
import { agentAppHandlers } from "./agent-apps";

vi.mock("electron", () => ({ shell: { openExternal: vi.fn() } }));

vi.mock("../vscode-bridge", () => ({
  focusVsCodeFolder: vi.fn(async () => {}),
  reloadVsCodeWindow: vi.fn(),
}));

const THREAD = "11111111-1111-4111-8111-111111111111";
const COPY = "01a21950-3146-7713-9497-0b58062171a6";
const CLAUDE_SESSION = "22222222-2222-4222-8222-222222222222";

type Handover =
  | { provider: "codex"; sessionId: string; folder: string }
  | {
      provider: "claude";
      sessionId: string;
      folder: string;
      needsReloadFirst: boolean;
      isClaudeOpen?: () => Promise<boolean>;
    };

function handlers(controls: {
  handOverToVsCode?: (id: string) => Promise<Handover>;
  vsCodeReloadTarget?: (id: string) => Promise<{
    folder: string;
    codexThread?: string;
    codexHomes: () => Promise<string[]>;
    checkState?: () => Promise<"held" | "clear">;
  }>;
  clearVsCodeHeld?: (id: string) => Promise<void>;
}) {
  const projectChats = { sessionControls: controls };
  return agentAppHandlers({ projectChats } as unknown as ApiContext);
}

it("lets go of the thread's Codex copy, then opens it in VS Code", async () => {
  vi.mocked(shell.openExternal).mockClear();
  const handOver = vi.fn(async () => ({
    provider: "codex" as const,
    sessionId: COPY,
    folder: "/work/repo",
  }));
  await handlers({ handOverToVsCode: handOver }).openThreadInVsCode([THREAD]);
  expect(handOver).toHaveBeenCalledWith(THREAD);
  expect(shell.openExternal).toHaveBeenCalledWith(
    `vscode://openai.chatgpt/local/${COPY}`,
  );
});

it("focuses the folder and opens a Claude thread in VS Code, reloading first only when stale", async () => {
  vi.mocked(shell.openExternal).mockClear();
  vi.mocked(focusVsCodeFolder).mockClear();
  vi.mocked(reloadVsCodeWindow).mockClear();
  const isClaudeOpen = vi.fn(async () => false);
  const clean = vi.fn(async () => ({
    provider: "claude" as const,
    sessionId: CLAUDE_SESSION,
    folder: "/work/repo",
    needsReloadFirst: false,
    isClaudeOpen,
  }));
  await handlers({ handOverToVsCode: clean }).openThreadInVsCode([THREAD]);
  expect(reloadVsCodeWindow).not.toHaveBeenCalled();
  expect(focusVsCodeFolder).toHaveBeenCalledWith("/work/repo");
  expect(shell.openExternal).toHaveBeenCalledWith(
    `vscode://anthropic.claude-code/open?session=${CLAUDE_SESSION}`,
  );

  vi.mocked(shell.openExternal).mockClear();
  vi.mocked(focusVsCodeFolder).mockClear();
  vi.mocked(reloadVsCodeWindow).mockResolvedValueOnce({
    installed: false,
    lockReleased: true,
  });
  const stale = vi.fn(async () => ({
    provider: "claude" as const,
    sessionId: CLAUDE_SESSION,
    folder: "/work/repo",
    needsReloadFirst: true,
    isClaudeOpen,
  }));
  await handlers({ handOverToVsCode: stale }).openThreadInVsCode([THREAD]);
  expect(reloadVsCodeWindow).toHaveBeenCalledWith("/work/repo", undefined, {
    openExternal: expect.any(Function),
    checkState: expect.any(Function),
  });
  expect(focusVsCodeFolder).not.toHaveBeenCalled();
  expect(shell.openExternal).toHaveBeenCalledWith(
    `vscode://anthropic.claude-code/open?session=${CLAUDE_SESSION}`,
  );
});

it("opens nothing when Relay can't let go of the thread", async () => {
  vi.mocked(shell.openExternal).mockClear();
  const refused = async () => {
    throw new Error("Wait for the current answer");
  };
  await expect(
    handlers({ handOverToVsCode: refused }).openThreadInVsCode([THREAD]),
  ).rejects.toThrow("Wait for the current answer");
  expect(shell.openExternal).not.toHaveBeenCalled();
});

it("reloads VS Code for the thread and clears vsCodeHeld only when the lock releases", async () => {
  const clearVsCodeHeld = vi.fn(async () => {});
  const checkState = vi.fn(async () => "clear" as const);
  const target = {
    folder: "/work/repo",
    codexThread: COPY,
    codexHomes: async () => ["/home/.codex"],
    checkState,
  };
  const api = handlers({
    vsCodeReloadTarget: vi.fn(async () => target),
    clearVsCodeHeld,
  });

  vi.mocked(reloadVsCodeWindow).mockResolvedValueOnce({
    installed: true,
    lockReleased: false,
  });
  expect(await api.reloadVsCodeForThread([THREAD])).toEqual({
    installed: true,
    lockReleased: false,
  });
  expect(reloadVsCodeWindow).toHaveBeenCalledWith("/work/repo", COPY, {
    openExternal: expect.any(Function),
    codexHomes: target.codexHomes,
    checkState,
  });
  expect(clearVsCodeHeld).not.toHaveBeenCalled();

  vi.mocked(reloadVsCodeWindow).mockResolvedValueOnce({
    installed: false,
    lockReleased: true,
  });
  expect(await api.reloadVsCodeForThread([THREAD])).toEqual({
    installed: false,
    lockReleased: true,
  });
  expect(clearVsCodeHeld).toHaveBeenCalledWith(THREAD);
});
