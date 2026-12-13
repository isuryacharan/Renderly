import type { TranscriptWord } from "@renderly/core";
import { describe, expect, it } from "vitest";
import { CHIP_WORDS, piecesOf, selectedSpan, sentenceAt } from "./words";

const word = (text: string, removed = false) =>
  ({ id: text, text, ...(removed ? { removed: {} } : {}) }) as unknown as TranscriptWord;

describe("the transcript panel's words", () => {
  it("selects either way round, and nothing once an end is gone", () => {
    const order = new Map([
      ["a", 0],
      ["b", 1],
      ["c", 2],
    ]);
    expect(selectedSpan(order, { anchor: "c", focus: "a" })).toEqual({ from: 0, to: 2 });
    expect(selectedSpan(order, { anchor: "a", focus: "gone" })).toBeNull();
    expect(selectedSpan(order, null)).toBeNull();
  });

  it("finds the sentence around a word, within its paragraph", () => {
    const words = ["One.", "Two", "words.", "Three", "now"].map((x) => word(x));
    const all = { from: 0, to: 4 };
    expect(sentenceAt(words, 1, all)).toEqual({ from: 1, to: 2 });
    expect(sentenceAt(words, 2, all)).toEqual({ from: 1, to: 2 });
    expect(sentenceAt(words, 4, all)).toEqual({ from: 3, to: 4 });
    expect(sentenceAt(words, 2, { from: 2, to: 4 })).toEqual({ from: 2, to: 2 });
  });

  it("folds a long run of removed words until it is opened", () => {
    const gone = Array.from({ length: CHIP_WORDS + 1 }, (_, i) => word(`g${i}`, true));
    const words = [word("a"), word("b", true), word("c"), ...gone, word("d")];
    const closed = piecesOf(words, new Set());
    expect(closed).toEqual([
      { word: 0 },
      { word: 1 },
      { word: 2 },
      { run: { from: 3, to: 3 + CHIP_WORDS } },
      { word: 4 + CHIP_WORDS },
    ]);
    expect(piecesOf(words, new Set(["g4"]))).toHaveLength(words.length);
  });
});
