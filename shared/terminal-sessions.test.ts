import { expect, it } from "vitest";
import {
  catchesUpFromVsCode,
  claudeInVsCodeUrl,
  opensInVsCode,
  sharedWithVsCode,
  vsCodeChat,
  type FromTerminal,
} from "./terminal-sessions";

const from = (over: Partial<FromTerminal>): FromTerminal => ({
  provider: "codex",
  session: "codex-vscode-01",
  how: "forked",
  open: false,
  vscode: true,
  through: "m1",
  ...over,
});

it("offers VS Code the conversation of a thread that carries on a VS Code Codex or Claude chat", () => {
  expect(opensInVsCode({ fromTerminal: from({}) })).toBe(false);
  expect(opensInVsCode({ fromTerminal: from({}), hasCodexSession: true })).toBe(
    true,
  );
  expect(opensInVsCode({ fromTerminal: from({ how: "resumed" }) })).toBe(true);
  expect(
    opensInVsCode({
      fromTerminal: from({ vscode: undefined }),
      hasCodexSession: true,
    }),
  ).toBe(false);
  // A VS Code Claude copy opens in VS Code once Claude has created a session here.
  expect(
    opensInVsCode({
      fromTerminal: from({ provider: "claude", how: "forked" }),
      hasCodexSession: true,
    }),
  ).toBe(false);
  expect(
    opensInVsCode({
      fromTerminal: from({ provider: "claude", how: "forked" }),
      hasClaudeSession: true,
    }),
  ).toBe(true);
  expect(
    opensInVsCode({
      fromTerminal: from({ provider: "claude", how: "resumed" }),
    }),
  ).toBe(true);
  expect(opensInVsCode({})).toBe(false);
  expect(claudeInVsCodeUrl("abc-123")).toBe(
    "vscode://anthropic.claude-code/open?session=abc-123",
  );
  expect(vsCodeChat({ provider: "claude", vscode: true })).toBe(true);
  expect(vsCodeChat({ provider: "codex", vscode: true })).toBe(true);
  expect(vsCodeChat({ provider: "claude" })).toBe(false);
});

it("shares and catches up from VS Code only for original VS Code chats and handed-over threads", () => {
  expect(sharedWithVsCode({ fromTerminal: from({ how: "resumed" }) })).toBe(
    true,
  );
  expect(
    sharedWithVsCode({
      fromTerminal: from({ provider: "claude", how: "resumed" }),
    }),
  ).toBe(true);
  expect(sharedWithVsCode({ openedInVsCode: true })).toBe(true);
  expect(sharedWithVsCode({ fromTerminal: from({}) })).toBe(false);
  expect(sharedWithVsCode({})).toBe(false);
  expect(
    catchesUpFromVsCode({ openedInVsCode: true, hasCodexSession: true }),
  ).toBe(true);
  expect(
    catchesUpFromVsCode({ openedInVsCode: true, hasClaudeSession: true }),
  ).toBe(true);
  expect(catchesUpFromVsCode({ openedInVsCode: true })).toBe(false);
  expect(catchesUpFromVsCode({ hasCodexSession: true })).toBe(false);
  // A copy not yet opened in VS Code isn't shared with VS Code yet.
  expect(
    catchesUpFromVsCode({ fromTerminal: from({}), hasCodexSession: true }),
  ).toBe(false);
  expect(catchesUpFromVsCode({ fromTerminal: from({ how: "resumed" }) })).toBe(
    true,
  );
  expect(
    catchesUpFromVsCode({
      fromTerminal: from({ provider: "claude", how: "resumed" }),
    }),
  ).toBe(true);
});
