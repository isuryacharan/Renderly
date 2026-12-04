import { describe, expect, it } from "vitest";
import { settleWindow, TAIL_SECONDS, WINDOW_SECONDS, type TimedWord } from "./stitch";

const word = (text: string, start: number, end: number): TimedWord => ({
  text,
  start,
  end,
  confidence: 1,
});

describe("settleWindow", () => {
  it("keeps every word of the last window", () => {
    const words = [word("a", 0, 1), word("b", 29, 29.5)];
    expect(settleWindow(words, 0, 30, true)).toEqual({ kept: words, next: 30 });
  });

  it("drops words ending in the tail and starts the next window after the last kept one", () => {
    const words = [word("a", 1, 2), word("b", 20, 24.5), word("c", 24.8, 25.4), word("d", 29, 30)];
    const { kept, next } = settleWindow(words, 0, 30, false);
    expect(kept.map((w) => w.text)).toEqual(["a", "b"]);
    expect(next).toBe(24.5);
  });

  it("moves on to the tail when no word ends before it", () => {
    expect(settleWindow([word("x", 36, 37)], 10, 40, false)).toEqual({ kept: [], next: 35 });
    expect(settleWindow([], 10, 40, false).next).toBe(40 - TAIL_SECONDS);
  });

  it("clamps words the model placed outside the window", () => {
    const { kept } = settleWindow([word("a", 9, 10.5), word("b", 19, 21)], 10, 20, true);
    expect(kept).toEqual([word("a", 10, 10.5), word("b", 19, 20)]);
  });

  it("recognises every word of a long track exactly once", () => {
    // A simulated recogniser: hears the words wholly inside a window, and a cut word as a
    // fragment ending at the window's end.
    const truth: TimedWord[] = [];
    for (let t = 0.3, i = 0; t < 600; i++) {
      const length = 0.15 + ((i * 37) % 11) / 10;
      truth.push(word(`w${i}`, t, t + length));
      t += length + ((i * 13) % 7) / 10;
    }
    const total = 600.5;
    const out: TimedWord[] = [];
    let start = 0;
    let windows = 0;
    for (;;) {
      const end = Math.min(start + WINDOW_SECONDS, total);
      const last = end >= total;
      const heard = truth
        .filter((w) => w.end > start && w.start < end)
        .map((w) =>
          w.start < start ? null : w.end > end ? word(`${w.text}-cut`, w.start, end) : w,
        )
        .filter((w): w is TimedWord => w !== null);
      const { kept, next } = settleWindow(heard, start, end, last);
      out.push(...kept);
      windows++;
      if (last) break;
      expect(next).toBeGreaterThan(start);
      start = next;
    }
    expect(out.map((w) => w.text)).toEqual(truth.map((w) => w.text));
    // Each window but the last advances by at least the window less its tail and one word.
    expect(windows).toBeLessThanOrEqual(Math.ceil(total / (WINDOW_SECONDS - TAIL_SECONDS - 2)));
  });
});
