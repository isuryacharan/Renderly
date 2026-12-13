import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  boundsOf,
  type Contour,
  contourOf,
  cubicLength,
  cubicsOf,
  dashes,
  edgeCoverage,
  ellipse,
  flatten,
  IDENTITY,
  measure,
  offsetContour,
  parameterAt,
  placement,
  pointAlong,
  pointOf,
  type Polyline,
  polystar,
  pushEdges,
  rectangle,
  repeaterCopies,
  reverseContour,
  roundCorners,
  ruleCoverage,
  strokeOutline,
  subCubic,
  trim,
  type Vertex,
} from "./index";

// On a grid of 1/64: shapes smaller than that mean nothing here.
const grid = (max: number) => fc.integer({ min: -max * 64, max: max * 64 }).map((n) => n / 64);
const coordinate = grid(300);
const tangent = grid(150);
const vertex: fc.Arbitrary<Vertex> = fc.oneof(
  fc.tuple(coordinate, coordinate, tangent, tangent, tangent, tangent),
  fc.tuple(coordinate, coordinate).map(([x, y]): Vertex => [x, y, 0, 0, 0, 0]),
);
const contour = fc.record({
  closed: fc.boolean(),
  vertices: fc.array(vertex, { minLength: 2, maxLength: 6 }),
});
const share = fc.double({ min: 0, max: 1, noNaN: true });
const v = (x: number, y: number): Vertex => [x, y, 0, 0, 0, 0];
const line = (...points: number[]): Polyline => ({ closed: false, points });

const polylineLength = ({ closed, points }: Polyline) => {
  let sum = 0;
  const n = points.length / 2;
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const j = (i + 1) % n;
    sum += Math.hypot(points[2 * j]! - points[2 * i]!, points[2 * j + 1]! - points[2 * i + 1]!);
  }
  return sum;
};

/** The distance from a point to a polyline. */
const distanceTo = ({ closed, points }: Polyline, x: number, y: number) => {
  let best = Infinity;
  const n = points.length / 2;
  for (let i = 0; i < (closed ? n : n - 1); i++) {
    const j = (i + 1) % n;
    const [ax, ay] = [points[2 * i]!, points[2 * i + 1]!];
    const [dx, dy] = [points[2 * j]! - ax, points[2 * j + 1]! - ay];
    const l = dx * dx + dy * dy;
    const t = l === 0 ? 0 : Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / l));
    best = Math.min(best, Math.hypot(x - ax - dx * t, y - ay - dy * t));
  }
  return best;
};

/** The winding number of closed outlines around a point, by the edges above it. */
const winding = (outlines: readonly Polyline[], x: number, y: number) => {
  let sum = 0;
  for (const { points } of outlines)
    for (let i = 0; i < points.length; i += 2) {
      const j = (i + 2) % points.length;
      const [x0, y0, x1, y1] = [points[i]!, points[i + 1]!, points[j]!, points[j + 1]!];
      if (x0 <= x === x1 <= x) continue;
      if (y0 + ((x - x0) * (y1 - y0)) / (x1 - x0) < y) sum += x1 > x0 ? 1 : -1;
    }
  return sum;
};

const areaOf = (outlines: readonly Polyline[]) => {
  let sum = 0;
  for (const { points } of outlines)
    for (let i = 0; i < points.length; i += 2) {
      const j = (i + 2) % points.length;
      sum += points[i]! * points[j + 1]! - points[j]! * points[i + 1]!;
    }
  return sum / 2;
};

describe("flattening", () => {
  it("keeps every point of a curve within the tolerance of its lines", () => {
    fc.assert(
      fc.property(contour, fc.constantFrom(0.02, 0.25, 2), (c, tolerance) => {
        const flat = flatten(c, tolerance);
        for (const cubic of cubicsOf(c))
          for (let i = 0; i <= 17; i++)
            expect(distanceTo(flat, ...pointOf(cubic, i / 17))).toBeLessThanOrEqual(
              tolerance + 1e-6,
            );
      }),
      { numRuns: 200 },
    );
  });

  it("leaves straight lines alone and never repeats a closed contour's start", () => {
    expect(flatten(rectangle([0, 0], [4, 2]), 0.01).points).toEqual([-2, -1, 2, -1, 2, 1, -2, 1]);
    const circle = flatten(ellipse([0, 0], [10, 10]), 0.01);
    expect(circle.points.slice(0, 2)).not.toEqual(circle.points.slice(-2));
  });

  it("agrees with the exact bounds of the curves", () => {
    fc.assert(
      fc.property(contour, (c) => {
        const box = boundsOf([c])!;
        const { points } = flatten(c, 0.001);
        const xs = points.filter((_, i) => i % 2 === 0);
        const ys = points.filter((_, i) => i % 2 === 1);
        const flat = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
        for (let k = 0; k < 4; k++) expect(Math.abs(box[k]! - flat[k]!)).toBeLessThan(0.002);
      }),
      { numRuns: 200 },
    );
  });
});

describe("arc length", () => {
  it("equals the length of fine lines, and adds up over parts", () => {
    fc.assert(
      fc.property(contour, share, (c, t) => {
        const total = measure(c).length;
        const lines = polylineLength(flatten(c, 1e-4));
        expect(Math.abs(total - lines)).toBeLessThan(0.01 + total * 1e-4);
        for (const cubic of cubicsOf(c)) {
          const whole = cubicLength(cubic);
          const start = cubicLength(cubic, 0, t);
          expect(Math.abs(whole - start - cubicLength(cubic, t, 1))).toBeLessThan(1e-3);
          expect(Math.abs(cubicLength(subCubic(cubic, 0, t)) - start)).toBeLessThan(1e-3);
        }
      }),
      { numRuns: 200 },
    );
  });

  it("finds the parameter at a distance", () => {
    fc.assert(
      fc.property(contour, share, (c, s) => {
        for (const cubic of cubicsOf(c)) {
          const length = cubicLength(cubic);
          const t = parameterAt(cubic, s * length);
          expect(Math.abs(cubicLength(cubic, 0, t) - s * length)).toBeLessThan(1e-3);
        }
      }),
      { numRuns: 200 },
    );
  });

  it("walks a circle at an even pace, round and round", () => {
    const m = measure(ellipse([5, 5], [200, 200]));
    expect(Math.abs(m.length - Math.PI * 200)).toBeLessThan(0.2);
    const quarter = pointAlong(m, m.length / 4)!;
    expect(quarter.x).toBeCloseTo(105, 3);
    expect(quarter.y).toBeCloseTo(5, 3);
    expect(quarter.angle).toBeCloseTo(Math.PI / 2, 3);
    expect(pointAlong(m, m.length * 1.25)!.x).toBeCloseTo(105, 3);
    expect(pointAlong(measure({ closed: false, vertices: [] }), 1)).toBeNull();
    // A straight line has no handles: its direction is still known at its ends.
    const straight = measure({ closed: false, vertices: [v(0, 0), v(0, 10)] });
    for (const d of [0, 5, 10]) {
      expect(pointAlong(straight, d)!.angle).toBeCloseTo(Math.PI / 2, 6);
      expect(pointAlong(straight, d)!.y).toBeCloseTo(d, 6);
    }
  });
});

describe("strokes", () => {
  const style = { width: 10, cap: "butt", join: "miter", miterLimit: 4 } as const;

  it("covers a line by its length times its width, with each cap", () => {
    const area = (cap: "butt" | "square" | "round") =>
      areaOf(strokeOutline(line(0, 0, 100, 0), { ...style, cap }, 0.001));
    expect(area("butt")).toBeCloseTo(1000, 6);
    expect(area("square")).toBeCloseTo(1100, 6);
    expect(area("round")).toBeCloseTo(1000 + Math.PI * 25, 1);
  });

  it("draws each join at a right angle", () => {
    const area = (join: "miter" | "bevel" | "round", miterLimit = 4) =>
      areaOf(strokeOutline(line(0, 0, 100, 0, 100, 100), { ...style, join, miterLimit }, 0.001));
    // Two 100 × 10 bars less the quarter of the corner they share, plus the join.
    const bars = 2000 - 25;
    expect(area("miter")).toBeCloseTo(bars + 25, 6);
    expect(area("miter", 1.2)).toBeCloseTo(bars + 12.5, 6);
    expect(area("bevel")).toBeCloseTo(bars + 12.5, 6);
    expect(area("round")).toBeCloseTo(bars + (Math.PI * 25) / 4, 1);
  });

  it("makes a ring of a closed path, whichever way it runs", () => {
    const circle = ellipse([0, 0], [200, 200]);
    for (const path of [circle, reverseContour(circle)]) {
      const rings = strokeOutline(flatten(path, 0.001), style, 0.001);
      expect(rings).toHaveLength(2);
      expect(Math.abs(areaOf(rings) - 2 * Math.PI * 100 * 10)).toBeLessThan(3);
      expect(winding(rings, 0, 0)).toBe(0);
      expect(winding(rings, 100, 0.1)).toBe(1);
    }
  });

  it("draws dots for lines of no length with round and square caps", () => {
    expect(strokeOutline(line(5, 5, 5, 5), style, 0.01)).toEqual([]);
    expect(areaOf(strokeOutline(line(5, 5), { ...style, cap: "square" }, 0.01))).toBe(100);
    expect(areaOf(strokeOutline(line(5, 5), { ...style, cap: "round" }, 0.001))).toBeCloseTo(
      Math.PI * 25,
      1,
    );
  });

  it("covers exactly what is within half its width (round caps and joins)", () => {
    fc.assert(
      fc.property(
        contour,
        fc.double({ min: 2, max: 80, noNaN: true }),
        fc.array(fc.tuple(coordinate, coordinate), { minLength: 30, maxLength: 30 }),
        (c, width, points) => {
          const flat = flatten(c, 0.02, 0.2);
          const round = { width, cap: "round", join: "round", miterLimit: 4 } as const;
          const outline = strokeOutline(flat, round, 0.02);
          for (const [x, y] of points) {
            const d = distanceTo(flat, x, y);
            // Curves cut into lines have mitred corners, a little outside the round ones.
            if (Math.abs(d - width / 2) < 0.1 + width * 0.01) continue;
            const w = winding(outline, x, y);
            if (d < width / 2) expect(w).toBeGreaterThan(0);
            else expect(w).toBe(0);
          }
        },
      ),
      { numRuns: 400 },
    );
  });

  it("cuts dashes of the right lengths, in order, from an offset", () => {
    const run = line(0, 0, 100, 0);
    const starts = (pattern: number[], offset?: number) =>
      dashes(run, pattern, offset).map((d) => d.points[0]);
    expect(dashes(run, [30, 10]).map((d) => d.points)).toEqual([
      [0, 0, 30, 0],
      [40, 0, 70, 0],
      [80, 0, 100, 0],
    ]);
    expect(dashes(run, [30, 10], 35)[0]!.points).toEqual([5, 0, 35, 0]);
    expect(dashes(run, [])).toEqual([run]);
    expect(dashes(run, [0, 0])).toEqual([run]);
    // An odd pattern goes through twice: 20 on, 20 off.
    expect(starts([20])).toEqual([0, 40, 80]);
    // Dots.
    expect(starts([0, 25])).toEqual([0, 25, 50, 75]);
  });

  it("keeps dashes whole over a closed line's start, and their length through corners", () => {
    const square = flatten(rectangle([0, 0], [40, 40]), 0.1);
    const cut = dashes(square, [30, 10], 10);
    expect(cut).toHaveLength(4);
    for (const d of cut) expect(polylineLength(d)).toBeCloseTo(30, 9);
    const pattern = fc.array(fc.double({ min: 1, max: 60, noNaN: true }), {
      minLength: 1,
      maxLength: 4,
    });
    fc.assert(
      fc.property(contour, pattern, coordinate, (c, list, offset) => {
        const flat = flatten(c, 0.1);
        const on = dashes(flat, list, offset).reduce((a, d) => a + polylineLength(d), 0);
        const all = list.length % 2 ? [...list, ...list] : list;
        const total = all.reduce((a, b) => a + b, 0);
        const part = all.filter((_, i) => i % 2 === 0).reduce((a, b) => a + b, 0) / total;
        // Whole patterns hold their share; only the two ends differ.
        expect(Math.abs(on - part * polylineLength(flat))).toBeLessThanOrEqual(total + 1e-6);
      }),
      { numRuns: 200 },
    );
  });
});

describe("coverage", () => {
  it("adds up to the area of any outline", () => {
    const inside = fc.double({ min: 1, max: 19, noNaN: true });
    fc.assert(
      fc.property(fc.array(fc.tuple(inside, inside), { minLength: 3, maxLength: 8 }), (points) => {
        const outline: Polyline = { closed: true, points: points.flat() };
        const edges: number[] = [];
        pushEdges(edges, outline, IDENTITY);
        let sum = 0;
        for (let y = 0; y < 20; y++)
          for (let x = 0; x < 20; x++)
            for (let i = 0; i < edges.length; i += 4)
              sum += edgeCoverage(edges[i]!, edges[i + 1]!, edges[i + 2]!, edges[i + 3]!, x, y);
        expect(Math.abs(sum - areaOf([outline]))).toBeLessThan(0.02);
      }),
      { numRuns: 300 },
    );
  });

  it("follows the fill rules", () => {
    const even = [0, 0.5, 1, 1.5, 2, -1, -2.25].map((s) => ruleCoverage(s, "evenodd"));
    expect(even).toEqual([0, 0.5, 1, 0.5, 0, 1, 0.25]);
    const all = [0, 0.5, 2, -0.5, -3].map((s) => ruleCoverage(s, "nonzero"));
    expect(all).toEqual([0, 0.5, 1, 0.5, 1]);
  });
});

describe("shapes", () => {
  const star = {
    star: true,
    position: [0, 0],
    points: 5,
    rotation: 0,
    outerRadius: 100,
    innerRadius: 40,
    outerRoundness: 0,
    innerRoundness: 0,
  } as const;

  it("draws ellipses, stars and polygons where they belong", () => {
    const flat = flatten(ellipse([10, 20], [200, 100]), 0.001);
    expect(Math.abs(areaOf([flat]) - Math.PI * 5000)).toBeLessThan(10);
    expect(polystar(star).vertices).toHaveLength(10);
    expect(polystar(star).vertices[0]![1]).toBeCloseTo(-100, 9);
    const round = measure(polystar({ ...star, star: false, points: 6, outerRoundness: 1 }));
    for (let i = 0; i < 40; i++) {
      const p = pointAlong(round, (round.length * i) / 40)!;
      expect(Math.abs(Math.hypot(p.x, p.y) - 100)).toBeLessThan(0.1);
    }
  });

  it("rounds a rectangle's corners no further than its sides allow", () => {
    expect(rectangle([0, 0], [10, 10], 0).vertices).toHaveLength(4);
    const pill = rectangle([0, 0], [100, 20], 999);
    expect(boundsOf([pill])).toEqual([-50, -10, 50, 10]);
    expect(Math.abs(areaOf([flatten(pill, 0.001)]) - (1600 + Math.PI * 100))).toBeLessThan(0.5);
  });

  it("places groups about their anchor", () => {
    const m = placement({ position: [100, 50], anchor: [10, 0], scale: [2, 2], rotation: 90 });
    const at = (x: number) => [m[0] * x + m[4], m[1] * x + m[5]].map((n) => Math.round(n));
    expect(at(10)).toEqual([100, 50]);
    expect(at(20)).toEqual([100, 70]);
  });
});

describe("modifiers", () => {
  const total = (c: readonly Contour[]) => c.reduce((a, b) => a + measure(b).length, 0);

  it("trims by arc length, over the start of a closed contour, alone or together", () => {
    const circle = ellipse([0, 0], [100, 100]);
    const square = rectangle([0, 0], [10, 10]);
    expect(trim([circle], 0, 1)).toEqual([circle]);
    expect(trim([circle], 0.3, 0.3)).toEqual([]);
    const over = trim([circle], 0.75, 1, 0.1);
    expect(over).toHaveLength(1);
    expect(total(over)).toBeCloseTo(total([circle]) / 4, 3);
    expect(total([trim([circle, square], 0, 0.5)[1]!])).toBeCloseTo(20, 3);
    const both = trim([circle, square], 0, 0.5, 0, true);
    expect(both).toHaveLength(1);
    expect(total(both)).toBeCloseTo(total([circle, square]) / 2, 3);
    fc.assert(
      fc.property(contour, share, share, coordinate, (c, a, b, offset) => {
        const kept = total(trim([c], a, b, offset));
        expect(Math.abs(kept - Math.abs(b - a) * total([c]))).toBeLessThan(0.01);
      }),
      { numRuns: 200 },
    );
  });

  it("joins curves back into a contour", () => {
    const cubics = cubicsOf(ellipse([0, 0], [10, 20]));
    expect(cubicsOf(contourOf(cubics))).toEqual(cubics);
  });

  it("rounds sharp corners only, by at most half of each side", () => {
    const rounded = roundCorners(rectangle([0, 0], [100, 40]), 10);
    const area = areaOf([flatten(rounded, 0.001)]);
    expect(Math.abs(area - (4000 - (4 - Math.PI) * 100))).toBeLessThan(0.5);
    expect(boundsOf([roundCorners(rectangle([0, 0], [100, 40]), 500)])).toEqual([-50, -20, 50, 20]);
    const circle = ellipse([0, 0], [100, 100]);
    expect(roundCorners(circle, 10)).toEqual(circle);
  });

  it("moves a closed outline out and in, until nothing is left", () => {
    const style = { join: "miter", miterLimit: 4 } as const;
    const box = rectangle([0, 0], [100, 40]);
    for (const c of [box, reverseContour(box)]) {
      const area = (by: number) => Math.abs(areaOf([offsetContour(c, by, style, 0.01)!]));
      expect(area(5)).toBeCloseTo(110 * 50, 6);
      expect(area(-5)).toBeCloseTo(90 * 30, 6);
      expect(offsetContour(c, -25, style, 0.01)).toBeNull();
    }
    const circle = ellipse([0, 0], [100, 100]);
    const wider = areaOf([offsetContour(circle, 10, style, 0.001)!]);
    expect(Math.abs(wider - Math.PI * 3600)).toBeLessThan(5);
    expect(offsetContour(circle, -60, style, 0.01)).toBeNull();
  });

  it("repeats with growing movement, power scale and fading copies", () => {
    const copies = repeaterCopies({
      copies: 2.5,
      offset: 0,
      anchor: [0, 0],
      position: [10, 0],
      scale: [0.5, 0.5],
      rotation: 0,
      startOpacity: 1,
      endOpacity: 0.5,
    });
    expect(copies.map((c) => c.matrix[4])).toEqual([0, 10, 20]);
    expect(copies.map((c) => c.matrix[0])).toEqual([1, 0.5, 0.25]);
    expect(copies.map((c) => c.opacity)).toEqual([1, 0.75, 0.25]);
  });
});
