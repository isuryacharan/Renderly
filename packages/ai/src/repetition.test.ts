import { describe, expect, it } from "vitest";
import { collapseRepeats, endsInLoop } from "./repetition";

describe("endsInLoop", () => {
  it("catches one token or a phrase repeated back to back", () => {
    expect(endsInLoop([1, 2, ...Array(8).fill(7)])).toBe(true);
    expect(endsInLoop([5, ...[3, 4, 5, 6].flatMap(() => [10, 11, 12])])).toBe(true);
    expect(endsInLoop([9, ...Array(4).fill([1, 2, 3, 4, 5]).flat()])).toBe(true);
  });

  it("lets ordinary speech through", () => {
    expect(endsInLoop([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])).toBe(false);
    expect(endsInLoop([1, 7, 7, 7, 2])).toBe(false);
    expect(endsInLoop([4, 10, 11, 12, 10, 11, 12])).toBe(false);
    expect(endsInLoop([])).toBe(false);
  });
});

describe("collapseRepeats", () => {
  const words = (s: string) => s.split(" ").map((text) => ({ text }));
  const text = (w: { text: string }[]) => w.map((x) => x.text).join(" ");

  it("keeps up to three repeats and collapses longer runs to one", () => {
    expect(text(collapseRepeats(words("no, no, no I said")))).toBe("no, no, no I said");
    expect(text(collapseRepeats(words("a b b b b b b c")))).toBe("a b c");
    expect(text(collapseRepeats(words("x go on go on go on go on go on y")))).toBe("x go on y");
  });
});
