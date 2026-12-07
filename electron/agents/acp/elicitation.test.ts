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

it("folds Antigravity's qN_other fields into single and multi-select questions and orders q1..q10 numerically", () => {
  const other = { type: "string", title: "Other" };
  const single = (title: string, opts: string[]) => ({
    type: "string",
    title,
    oneOf: opts.map((label, i) => ({ const: String(i + 1), title: label })),
  });
  const questions = formQuestions({
    mode: "form",
    message: "The agent has 3 questions.",
    requestedSchema: {
      properties: {
        q1: single("Deploy target?", ["staging", "production"]),
        q1_other: other,
        q10: single("Ship it?", ["Yes"]),
        q10_other: other,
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
  })!;

  expect(questions.map((q) => q.question.id)).toEqual(["q1", "q2", "q10"]);
  expect(questions.every((q) => q.question.allowCustomAnswer)).toBe(true);
  expect(
    formContent(questions, {
      q1: ["Use canary"],
      q2: ["1", "Fuzzing"],
      q10: ["1"],
    }),
  ).toEqual({
    q1_other: "Use canary",
    q2: ["1"],
    q2_other: "Fuzzing",
    q10: "1",
  });

  // A companion _other field stays separate when its base is not a choice field.
  const nonChoice = formQuestions({
    mode: "form",
    message: "Confirm",
    requestedSchema: {
      properties: {
        confirm: { type: "boolean", title: "Proceed?" },
        confirm_other: { type: "string", title: "Reason" },
      },
    },
  })!;
  expect(nonChoice.map((q) => q.question.id)).toEqual([
    "confirm",
    "confirm_other",
  ]);
});
