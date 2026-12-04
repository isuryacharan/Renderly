import { describe, expect, it } from "vitest";
import { cubicEase, lottieFrameAt, lottieInfo, lottieProblems, lottieScene } from "./lottie";

const square = (extra: Record<string, unknown> = {}) => ({
  v: "5.7.0",
  fr: 30,
  ip: 0,
  op: 30,
  w: 100,
  h: 80,
  layers: [
    {
      ty: 4,
      ind: 1,
      ip: 0,
      op: 30,
      st: 0,
      ks: {
        p: { a: 0, k: [50, 40] },
        o: {
          a: 1,
          k: [
            { t: 0, s: [0], o: { x: [0], y: [0] }, i: { x: [1], y: [1] } },
            { t: 10, s: [100] },
          ],
        },
      },
      shapes: [
        { ty: "rc", p: { a: 0, k: [0, 0] }, s: { a: 0, k: [20, 10] } },
        { ty: "st", c: { a: 0, k: [0, 0, 1] }, o: { a: 0, k: 100 }, w: { a: 0, k: 2 } },
        { ty: "fl", c: { a: 0, k: [1, 0, 0] }, o: { a: 0, k: 50 } },
      ],
      ...extra,
    },
  ],
});

describe("cubicEase", () => {
  it("is exact at the ends and linear on the diagonal", () => {
    expect(cubicEase(0.42, 0, 0.58, 1, 0)).toBe(0);
    expect(cubicEase(0.42, 0, 0.58, 1, 1)).toBe(1);
    for (const x of [0.1, 0.37, 0.5, 0.9]) expect(cubicEase(0, 0, 1, 1, x)).toBeCloseTo(x, 9);
  });

  it("is symmetric for ease-in-out and overshoots for a back curve", () => {
    expect(cubicEase(0.42, 0, 0.58, 1, 0.5)).toBeCloseTo(0.5, 9);
    expect(cubicEase(0.42, 0, 0.58, 1, 0.25)).toBeCloseTo(1 - cubicEase(0.42, 0, 0.58, 1, 0.75), 9);
    expect(
      Math.max(...[0.6, 0.7, 0.8].map((x) => cubicEase(0.34, 1.56, 0.64, 1, x))),
    ).toBeGreaterThan(1);
  });
});

describe("lottieScene", () => {
  it("accepts the sample", () => expect(lottieProblems(square())).toEqual([]));

  it("evaluates keyframed opacity with linear easing and holds past the last key", () => {
    const at = (frame: number) =>
      lottieScene(square(), frame).draws.map((d) => (d.fill ?? d.stroke)!.color[3]);
    expect(at(0)).toEqual([]); // opacity 0: nothing drawn
    const half = at(5);
    expect(half[0]).toBeCloseTo(0.5 * 0.5, 9); // fill (drawn first: below) at 50% × layer 50%
    expect(half[1]).toBeCloseTo(0.5, 9); // stroke
    expect(at(20)).toEqual([0.5, 1]);
  });

  it("paints bottom first: the item listed last is drawn first", () => {
    const draws = lottieScene(square(), 20).draws;
    expect(draws.map((d) => (d.fill ? "fill" : "stroke"))).toEqual(["fill", "stroke"]);
    expect(draws[0]!.matrix).toEqual([1, 0, 0, 1, 50, 40]);
    // The rectangle, centred on the layer's origin.
    expect(draws[0]!.paths[0]!.slice(0, 3)).toEqual([0, -10, -5]);
  });

  it("follows parents and hides layers outside ip..op", () => {
    const doc = square({ parent: 2 });
    doc.layers.push({
      ty: 3,
      ind: 2,
      ip: 0,
      op: 30,
      st: 0,
      ks: { p: { a: 0, k: [10, 0] } },
    } as never);
    expect(lottieProblems(doc)).toEqual([]);
    expect(lottieScene(doc, 20).draws[0]!.matrix).toEqual([1, 0, 0, 1, 60, 40]);
    const late = square({ ip: 15 });
    expect(lottieScene(late, 10).draws).toEqual([]);
  });

  it("is a pure function of the frame", () => {
    const a = JSON.stringify(lottieScene(square(), 7.25));
    lottieScene(square(), 3);
    expect(JSON.stringify(lottieScene(square(), 7.25))).toBe(a);
  });
});

describe("lottieFrameAt", () => {
  const info = lottieInfo(square());
  it("loops over ip..op", () => {
    expect(lottieFrameAt(info, 0, true)).toBe(0);
    expect(lottieFrameAt(info, 0.5, true)).toBe(15);
    expect(lottieFrameAt(info, 1.5, true)).toBe(15);
  });
  it("holds the last frame when it does not loop", () => {
    expect(lottieFrameAt(info, 5, false)).toBe(29);
  });
});
