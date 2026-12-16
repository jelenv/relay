import { expect, it } from "vitest";
import { formContent, formQuestions } from "./elicitation";

it("answers a yes-or-no field with a boolean, as its schema asks", () => {
  const questions = formQuestions({
    mode: "form",
    message: "Overwrite the file?",
    requestedSchema: {
      properties: {
        overwrite: { type: "boolean", title: "Overwrite" },
        backup: { type: "boolean", title: "Keep a backup" },
      },
    },
  })!;
  expect(
    formContent(questions, { overwrite: ["true"], backup: ["false"] }),
  ).toEqual({ overwrite: true, backup: false });
});

const other = { type: "string", title: "Other" };

const single = (title: string, opts: string[]) => ({
  type: "string",
  title,
  oneOf: opts.map((label, i) => ({ const: String(i + 1), title: label })),
});

it("folds Antigravity's qN_other fields into choices and orders the qN questions by number", () => {
  const questions = formQuestions(
    {
      mode: "form",
      message: "The agent has 4 questions.",
      requestedSchema: {
        properties: {
          q1: single("Deploy target?", ["staging", "production"]),
          q1_other: other,
          q10: single("Ship it?", ["Yes"]),
          q10_other: other,
          notes: { type: "string", title: "Anything else?" },
          q2: {
            type: "array",
            title: "Verification stages?",
            items: {
              anyOf: [
                { const: "1", title: "Typecheck" },
                { const: "2", title: "Tests" },
              ],
            },
          },
          q2_other: other,
        },
      },
    },
    "_other",
  )!;

  expect(questions.map((q) => q.question.id)).toEqual([
    "q1",
    "q2",
    "notes",
    "q10",
  ]);
  expect(questions.map((q) => q.question.allowCustomAnswer)).toEqual([
    true,
    true,
    undefined,
    true,
  ]);
  expect(
    formContent(questions, {
      q1: ["Use canary"],
      q2: ["Typecheck", "Fuzzing"],
      q10: ["Yes"],
    }),
  ).toEqual({
    q1_other: "Use canary",
    q2: ["1"],
    q2_other: "Fuzzing",
    q10: "1",
  });
  // Typed text that happens to be an option's value is the user's own words.
  expect(formContent(questions, { q1: ["2"] })).toEqual({ q1_other: "2" });
});

it("leaves an _other field its own question unless the agent names it as the choice's own words", () => {
  const properties = {
    region: single("Region?", ["EU", "US"]),
    region_other: other,
    confirm: { type: "boolean", title: "Proceed?" },
    confirm_other: { type: "string", title: "Reason" },
  };
  const ids = (suffix?: string) =>
    formQuestions(
      { mode: "form", message: "Where?", requestedSchema: { properties } },
      suffix,
    )!.map((q) => q.question.id);

  expect(ids()).toEqual(["region", "region_other", "confirm", "confirm_other"]);
  expect(ids("_other")).toEqual(["region", "confirm", "confirm_other"]);
});
