import { describe, expect, it } from "vitest";
import { wordsOf } from "./shell-words";

describe("wordsOf", () => {
  it("takes the quotes off each word", () => {
    expect(wordsOf(`grep -rn "a b" 'c d' e`)).toEqual(["grep", "-rn", "a b", "c d", "e"]);
    expect(wordsOf(String.raw`echo "say \"hi\""`)).toEqual(["echo", String.raw`say \"hi\"`]);
  });

  it("reads a quote that never closes as plain words", () => {
    expect(wordsOf(`python -c "print(1)`)).toEqual(["python", "-c", `"print(1)`]);
  });

  it("splits a quote that never closes over Windows paths at once", () => {
    // The shape that hung Relay: `python -c "` cut off, then raw-string paths.
    const paths = Array.from({ length: 5 }, (_, i) => String.raw`r'C:\Users\me\AppData\Local\Temp\run-${i}\results.json',`);
    const segment = `python -B -c "\nimport json\npaths = [\n${paths.join("\n")}`;
    const started = performance.now();
    const words = wordsOf(segment);
    expect(performance.now() - started).toBeLessThan(200);
    expect(words.slice(0, 4)).toEqual(["python", "-B", "-c", `"`]);
  });
});
