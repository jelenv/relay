import { expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ChatSummary } from "../../../shared/projects";
import type { FromTerminal } from "../../../shared/terminal-sessions";
import { ThreadLine } from "./ThreadLine";

const chat: ChatSummary = {
  id: "thread",
  projectId: "project",
  title: "Navrhni další krok",
  scope: { kind: "project" },
  created: 1,
  updated: 2,
  branch: "main",
};

const fromVsCode = (how: FromTerminal["how"]): FromTerminal => ({
  provider: "codex",
  session: "codex-1",
  how,
  open: false,
  vscode: true,
  through: "m1",
});

const text = (value: ChatSummary, showRef = true) =>
  renderToStaticMarkup(<ThreadLine chat={value} showRef={showRef} />).replace(
    /<[^>]+>/g,
    "",
  );

it("says which VS Code chat a thread carries on, after its branch", () => {
  expect(text({ ...chat, fromTerminal: fromVsCode("resumed") })).toBe(
    "main·VS Code",
  );
  expect(text({ ...chat, fromTerminal: fromVsCode("forked") })).toBe(
    "main·VS Code copy",
  );
  // A scratch thread shows no branch, only where it came from.
  expect(text({ ...chat, fromTerminal: fromVsCode("forked") }, false)).toBe(
    "VS Code copy",
  );
});

it("leaves other threads' line to their branch", () => {
  expect(text(chat)).toBe("main");
  const terminal = { ...fromVsCode("forked"), vscode: undefined };
  expect(text({ ...chat, fromTerminal: terminal })).toBe("main");
  expect(text(chat, false)).toBe("");
});
