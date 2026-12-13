import {
  type Contour,
  ellipse,
  flatten,
  IDENTITY,
  placement,
  type Polyline,
  polystar,
  rectangle,
  strokeOutline,
} from "@renderly/vector";
import { describe, expect, it } from "vitest";
import { shapePicture } from "./reference";
import { joinScenes, packPaints } from "./shape-runtime";
import { type Ink, Ramps, shapePaint, type ShapeScene } from "./shape-scene";

const SIZE = { width: 64, height: 48 };
const WHITE: Ink = { kind: "solid", color: "#ffffff" };

const sceneOf = (
  outlines: Polyline[],
  { m = IDENTITY, rule = "nonzero", ink = WHITE, opacity = 1 }: Record<string, unknown> = {},
): ShapeScene => {
  const ramps = new Ramps();
  const paint = shapePaint(
    outlines,
    m as typeof IDENTITY,
    rule as "nonzero",
    ink as Ink,
    opacity as number,
    SIZE,
    ramps,
  );
  return { paints: paint ? [paint] : [], ...ramps.finish() };
};
const draw = (...args: Parameters<typeof sceneOf>) =>
  shapePicture(sceneOf(...args), SIZE.width, SIZE.height);
const lines = (c: Contour) => flatten(c, 0.02);
const alpha = (image: ReturnType<typeof draw>, x: number, y: number) =>
  image.data[(y * SIZE.width + x) * 4 + 3]!;

/** Coverage by counting: the share of 12 × 12 points of a pixel inside, by the winding rule. */
function counted(outlines: Polyline[], x: number, y: number, rule: "nonzero" | "evenodd") {
  const n = 12;
  let inside = 0;
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const [px, py] = [x + (i + 0.5) / n, y + (j + 0.5) / n];
      let winding = 0;
      for (const { points: p } of outlines)
        for (let k = 0; k < p.length; k += 2) {
          const l = (k + 2) % p.length;
          const [ax, ay, bx, by] = [p[k]!, p[k + 1]!, p[l]!, p[l + 1]!];
          if (ax <= px === bx <= px) continue;
          if (ay + ((px - ax) * (by - ay)) / (bx - ax) < py) winding += bx > ax ? 1 : -1;
        }
      if (rule === "nonzero" ? winding !== 0 : winding % 2 !== 0) inside++;
    }
  return inside / (n * n);
}

describe("shape paints", () => {
  it("cover whole pixels fully and shared ones by their part", () => {
    const image = draw([lines(rectangle([20.25, 20], [20.5, 10.5]))]);
    expect(alpha(image, 15, 20)).toBe(1);
    expect(alpha(image, 9, 20)).toBe(0);
    expect(alpha(image, 10, 20)).toBe(1);
    expect(alpha(image, 30, 20)).toBeCloseTo(0.5, 6);
    expect(alpha(image, 15, 14)).toBeCloseTo(0.25, 6);
    expect(alpha(image, 30, 14)).toBeCloseTo(0.125, 6);
    expect(alpha(image, 31, 20)).toBe(0);
  });

  it("match counting points, for fills of both rules and strokes", () => {
    const star = polystar({
      star: false,
      position: [30.3, 24.1],
      points: 5,
      rotation: 8,
      outerRadius: 21,
      innerRadius: 0,
      outerRoundness: 0.3,
      innerRoundness: 0,
    });
    // The corners taken two at a time: a star that crosses itself.
    const crossed = {
      closed: true,
      vertices: [0, 2, 4, 1, 3].map((i) => star.vertices[i]!),
    };
    const ring = strokeOutline(
      lines(ellipse([32, 24], [40.7, 30.2])),
      { width: 5.3, cap: "round", join: "round", miterLimit: 4 },
      0.02,
    );
    const cases: [Polyline[], "nonzero" | "evenodd"][] = [
      [[lines(star)], "nonzero"],
      [[lines(crossed)], "evenodd"],
      [[lines(crossed)], "nonzero"],
      [ring, "nonzero"],
    ];
    for (const [outlines, rule] of cases) {
      const image = draw(outlines, { rule });
      let off = 0;
      for (let y = 0; y < SIZE.height; y++)
        for (let x = y % 2; x < SIZE.width; x += 2)
          if (Math.abs(alpha(image, x, y) - counted(outlines, x, y, rule)) > 0.07) off++;
      // Where two lines of one outline cross inside a pixel its parts add up, or cancel.
      expect(off).toBeLessThanOrEqual(outlines === cases[0]![0] || outlines === ring ? 0 : 16);
    }
  });

  it("are the same picture whether or not they reach past the frame", () => {
    const big = lines(ellipse([10, 10], [90, 70]));
    const image = draw([big]);
    for (const [x, y] of [
      [0, 0],
      [0, 40],
      [40, 0],
      [50, 25],
      [20, 43],
      [54, 12],
    ] as const)
      expect(Math.abs(alpha(image, x, y) - counted([big], x, y, "nonzero"))).toBeLessThan(0.07);
    expect(sceneOf([big], { m: placement({ position: [500, 0] }) }).paints).toEqual([]);
    expect(sceneOf([big], { m: placement({ position: [NaN, 0] }) }).paints).toEqual([]);
  });

  it("put gradients where the shape is", () => {
    const stops = [
      { at: 0, color: "#000000" },
      { at: 1, color: "#ff0000" },
    ];
    const box = [lines(rectangle([0, 0], [40, 20]))];
    const m = placement({ position: [32, 24] });
    const red = (ink: Ink, x: number) => draw(box, { m, ink }).data[(24 * SIZE.width + x) * 4]!;
    const linear: Ink = { kind: "linear", stops, start: [-20, 0], end: [20, 0] };
    expect(red(linear, 12)).toBeCloseTo(0.0125, 2);
    expect(red(linear, 32)).toBeCloseTo(0.5125, 2);
    expect(red(linear, 51)).toBeCloseTo(0.9875, 2);
    const radial: Ink = { kind: "radial", stops, start: [0, 0], end: [10, 0] };
    expect(red(radial, 32)).toBeCloseTo(0.07, 1);
    expect(red(radial, 36)).toBeCloseTo(0.45, 1);
    expect(red(radial, 48)).toBe(1);
    // The bright point moved towards the end: 0 there, still 1 at the edge on both sides.
    const focal: Ink = { ...radial, highlight: 0.8, highlightAngle: 0 };
    expect(red(focal, 40)).toBeLessThan(red(focal, 32));
    expect(red(focal, 41)).toBeGreaterThan(0.5);
    expect(red(focal, 22)).toBeCloseTo(0.97, 1);
    // A gradient of no length is its last colour.
    expect(red({ ...linear, end: [-20, 0] }, 32)).toBe(1);
  });

  it("fade by opacity and disappear without any", () => {
    const box = [lines(rectangle([20, 20], [10, 10]))];
    expect(alpha(draw(box, { opacity: 0.5 }), 20, 20)).toBe(0.5);
    expect(sceneOf(box, { opacity: 0 }).paints).toEqual([]);
    expect(sceneOf(box, { ink: { kind: "solid", color: "#ffffff00" } }).paints).toEqual([]);
  });
});

describe("shapes drawn together", () => {
  const box = (x: number) => [lines(rectangle([x, 20], [20, 20]))];
  const shade = (color: string): Ink => ({
    kind: "linear",
    stops: [
      { at: 0, color },
      { at: 1, color: "#00ff0080" },
    ],
    start: [0, 0],
    end: [40, 0],
  });

  it("are the same picture as one over the other, each with its own gradient", () => {
    const scenes = [
      sceneOf(box(16), { ink: shade("#ff0000") }),
      sceneOf(box(24), { opacity: 0.5 }),
      sceneOf(box(32), { ink: shade("#0000ff"), opacity: 0.7 }),
    ];
    const [joined, ...others] = joinScenes(scenes);
    expect(others).toEqual([]);
    expect(joined!.rows).toBe(2);
    const together = shapePicture(joined!, SIZE.width, SIZE.height);
    const apart = scenes.map((s) => shapePicture(s, SIZE.width, SIZE.height));
    for (let i = 0; i < together.data.length; i++) {
      const alphaAt = i - (i % 4) + 3;
      const over = apart.reduce((under, p) => p.data[i]! + under * (1 - p.data[alphaAt]!), 0);
      expect(together.data[i]).toBeCloseTo(over, 5);
    }
  });

  it("take more draws past the ramps and the edges one draw takes", () => {
    const shaded = sceneOf(box(16), { ink: shade("#ff0000") });
    const joined = joinScenes(Array.from({ length: 1500 }, () => shaded));
    expect(joined.map((s) => s.rows)).toEqual([1024, 476]);
    expect(joinScenes([])).toEqual([]);
    const paint = { ...shaded.paints[0]!, edges: new Float32Array(4 * 50_000) };
    const batches = packPaints([paint, paint, paint], { width: 1920, height: 1080 });
    expect(batches.map((b) => b.length)).toEqual([2, 1]);
  });
});
