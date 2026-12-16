// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CommandOption } from "../../../shared/commands";
import type { Project } from "../../../shared/projects";
import type { TerminalSession } from "../../../shared/terminal-sessions";
import { api } from "../../lib/api";
import { setVsCodeCodexChats } from "./chat-way";
import { useResumeCommand } from "./useResumeCommand";

vi.mock("../../lib/api", () => ({
  api: {
    terminalSessions: vi.fn(),
    continueTerminalSession: vi.fn(),
  },
}));

const listed = vi.mocked(api.terminalSessions);
const continued = vi.mocked(api.continueTerminalSession);

const here: Project = {
  id: "p1",
  name: "Sample",
  path: "/tmp/sample",
} as Project;

const remote: Project = {
  ...here,
  computer: { id: "c1", name: "remote-computer", projectId: "p9" },
};

let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
let shown: CommandOption[] = [];
let resume: ReturnType<typeof useResumeCommand>;

/** Asks for the `/resume` options on every render, as the composer's menu does. */
function Menu({
  project,
  workspace,
}: {
  project: Project;
  workspace: "checkout" | "worktree";
}) {
  resume = useResumeCommand({
    project,
    settingsKey: "t1",
    workspace,
    onContinued: async () => {},
    onOpenThread: async () => {},
    onError: () => {},
  });
  shown = resume.options("resume", "") ?? [];
  return null;
}

async function open(
  project: Project,
  workspace: "checkout" | "worktree" = "checkout",
) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={qc}>
        <Menu project={project} workspace={workspace} />
      </QueryClientProvider>,
    );
  });
  // Lets a failed lookup land and any re-render it causes run.
  for (let i = 0; i < 5; i++)
    await act(() => new Promise((r) => setTimeout(r)));
}

beforeEach(() => {
  container = document.createElement("div");
  root = createRoot(container);
  shown = [];
  listed.mockReset();
  continued.mockReset();
});

afterEach(() => {
  act(() => root.unmount());
  act(() => setVsCodeCodexChats("original"));
});

it("says the lookup failed instead of looking forever, and asks once", async () => {
  listed.mockRejectedValue(new Error("Couldn't read the sessions folder"));
  await open(here);
  expect(listed).toHaveBeenCalledTimes(1);
  expect(shown.map((o) => o.label)).toEqual(["Couldn't look for sessions"]);
  expect(shown[0].description).toBe("Couldn't read the sessions folder");
});

it("lists a project's sessions on its own computer, which a worktree here can't continue", async () => {
  listed.mockResolvedValue([
    {
      provider: "codex",
      id: "0199aaaa-bbbb",
      title: "Fix the login",
      updated: Date.now(),
      turns: 3,
    } as TerminalSession,
  ]);
  await open(remote);
  expect(listed).toHaveBeenCalledWith("p1");
  expect(shown[0].description).toMatch(/^Runs on remote-computer · Codex/);
  await open(remote, "worktree");
  expect(resume.command("resume", "codex:0199aaaa-bbbb")).toBe(
    "A session on remote-computer goes on in its checkout: pick Current checkout first.",
  );
});

it("defaults to original for VS Code Codex and Claude sessions and respects copy when set", async () => {
  listed.mockResolvedValue([
    {
      provider: "codex",
      id: "vscode-codex-01",
      title: "VS Code Codex",
      updated: Date.now(),
      turns: 1,
      vscode: true,
    } as TerminalSession,
    {
      provider: "codex",
      id: "terminal-codex-01",
      title: "Terminal Codex",
      updated: Date.now(),
      turns: 1,
    } as TerminalSession,
    {
      provider: "claude",
      id: "vscode-claude-01",
      title: "VS Code Claude",
      updated: Date.now(),
      turns: 1,
      vscode: true,
    } as TerminalSession,
  ]);
  continued.mockResolvedValue({
    chat: { id: "c1" } as never,
    created: false,
  });
  await open(here);

  resume.command("resume", "codex:vscode-codex-01");
  resume.command("resume", "codex:terminal-codex-01");
  resume.command("resume", "claude:vscode-claude-01");
  await act(() => new Promise((r) => setTimeout(r)));

  expect(continued.mock.calls.map((c) => c[1])).toEqual([
    { provider: "codex", session: "vscode-codex-01", original: true },
    { provider: "codex", session: "terminal-codex-01" },
    { provider: "claude", session: "vscode-claude-01", original: true },
  ]);

  // Continuing the original VS Code chat in a worktree is blocked for both providers.
  await open(here, "worktree");
  expect(resume.command("resume", "codex:vscode-codex-01")).toContain(
    "Current checkout",
  );
  expect(resume.command("resume", "claude:vscode-claude-01")).toContain(
    "Current checkout",
  );
  expect(continued).toHaveBeenCalledTimes(3);

  // Switching to copy allows continuing in a worktree without `original`.
  act(() => setVsCodeCodexChats("copy"));
  await open(here, "worktree");
  resume.command("resume", "codex:vscode-codex-01");
  resume.command("resume", "claude:vscode-claude-01");
  await act(() => new Promise((r) => setTimeout(r)));
  expect(continued.mock.calls.slice(3).map((c) => c[1])).toEqual([
    { provider: "codex", session: "vscode-codex-01" },
    { provider: "claude", session: "vscode-claude-01" },
  ]);
});
