import { describe, expect, it } from "vitest";
import { bestSpeech } from "./analysis-cache";
import type { Transcript } from "./transcript";

const heard = (model: string, ...starts: number[]): Transcript => ({
  language: "en",
  words: starts.map((s) => ({ start: s, end: s + 1, text: `${model}${s}`, confidence: 1 })),
  model: { id: model, hash: "h" },
  device: "wasm",
});
const entry = (
  model: string,
  at: { start: number; end: number } | null,
  value: Transcript,
  language = "en",
) => ({ key: { model: { id: model, revision: "h" }, params: { language }, at }, value });
const texts = (found: ReturnType<typeof bestSpeech>) => found?.transcript.words.map((w) => w.text);

describe("the transcript to show for a stream", () => {
  it("is the whole recording's, by the better model, before any stretch", () => {
    const kept = [
      entry("small", null, heard("small", 1, 5, 9)),
      entry("large", null, heard("large", 1, 5)),
      entry("large", { start: 0, end: 4 }, heard("large", 1)),
    ];
    const found = bestSpeech(kept, ["large", "small"]);
    expect(found?.whole).toBe(true);
    expect(texts(found)).toEqual(["large1", "large5"]);
  });

  it("puts stretches of one model and language together, each word once", () => {
    const kept = [
      entry("small", { start: 10, end: 20 }, heard("small", 11, 19)),
      entry("small", { start: 0, end: 12 }, heard("small", 1, 11)),
      entry("small", { start: 2, end: 8 }, heard("small", 3)),
      entry("large", { start: 0, end: 5 }, heard("large", 1)),
    ];
    const found = bestSpeech(kept, ["large", "small"]);
    expect(found?.whole).toBe(false);
    expect(texts(found)).toEqual(["small1", "small11", "small19"]);
  });

  it("says a recording was heard and had no words, and nothing of one never heard", () => {
    expect(bestSpeech([entry("large", null, heard("large"))], [])).toMatchObject({ whole: true });
    expect(bestSpeech([], ["large"])).toBeNull();
  });
});
