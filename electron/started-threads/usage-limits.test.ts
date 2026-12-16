import { expect, test } from "vitest";
import type { ChatMessage, ProjectChat } from "../../shared/projects";
import { mapCodexCredits } from "../../shared/provider-usage-responses";
import { usageLimits } from "./usage-limits";

const caller: ProjectChat = {
  id: "thread",
  projectId: "project",
  title: "Budget",
  scope: { kind: "project" },
  created: 1,
  updated: 1,
  accounts: { codex: "work" },
  messages: [],
};

const model = { name: "Astra", effort: "high" } as const;
const tokens = { input: 10, cacheRead: 120, cacheWrite: 0, output: 4 };

const answer: ChatMessage = {
  id: "answer",
  role: "assistant",
  provider: "codex",
  body: "private text",
  created: 2,
  version: 1,
  status: "complete",
  model,
  tokens,
};

test("a fresh account balance is separate from the main conversation's recorded tokens", async () => {
  const messages: ChatMessage[] = [
    answer,
    { ...answer, id: "side", parentId: "answer" },
    { ...answer, id: "other", provider: "claude" },
    { ...answer, id: "prompt", role: "user" },
    { ...answer, id: "second" },
    {
      ...answer,
      id: "live",
      status: "streaming",
      model: { ...model, fast: true },
    },
  ];
  const rows = await usageLimits(
    { ...caller, messages },
    async (provider, force, account) => {
      if (provider !== "codex") return { provider, windows: [], message: null };
      expect([force, account]).toEqual([true, "work"]);
      const credits = mapCodexCredits({
        credits: { has_credits: true, balance: "1234.551" },
      });
      return { provider, windows: [], credits, message: null };
    },
  );
  const codex = rows.find((row) => row.agent === "codex");
  expect(codex?.credits).toEqual({
    scope: "account",
    unlimited: false,
    balance: 1234.551,
  });
  expect(codex?.thread).toEqual({
    active: { model: "Astra", fast: true },
    recordedTokensByModel: [
      {
        model: "Astra",
        fast: false,
        tokens: { input: 20, cacheRead: 240, cacheWrite: 0, output: 8 },
      },
      { model: "Astra", fast: true, tokens },
    ],
  });
  expect(JSON.stringify(rows)).not.toContain(answer.body);
  expect(
    rows
      .filter((row) => row.agent !== "codex")
      .every((row) => !row.credits && !row.thread),
  ).toBe(true);
});

test("unlimited credits don't look like an empty balance", async () => {
  const rows = await usageLimits(caller, async (provider) => ({
    provider,
    windows: [],
    message: null,
    credits: { unlimited: true, balance: 0 },
  }));
  expect(rows.find((row) => row.agent === "codex")?.credits).toEqual({
    scope: "account",
    unlimited: true,
    balance: null,
  });
});
