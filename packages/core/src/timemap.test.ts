import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  MAX_SPEED,
  MIN_GAP,
  MIN_SPEED,
  SPEED_PRESETS,
  clipOffset,
  curveLength,
  curveProblem,
  sliceCurve,
  sourceOffset,
  speedAt,
  speedAtTime,
  type ClipTiming,
  type CurvePoint,
} from "./timemap";
import { FLICKS_PER_SECOND } from "./time";

const S = FLICKS_PER_SECOND;

/** A curved clip over `span` whose duration is the curve's length, rounded to a 30 fps frame. */
function curved(points: CurvePoint[], span = 10 * S): ClipTiming {
  const frame = S / 30;
  return {
    span,
    duration: Math.round((span * curveLength(points)) / frame) * frame,
    curve: points,
  };
}

const arbitraryCurve = fc
  .array(
    fc.record({
      x: fc.double({ min: 0.001, max: 0.999, noNaN: true }),
      v: fc.double({ min: MIN_SPEED, max: MAX_SPEED, noNaN: true }),
    }),
    { maxLength: 8 },
  )
  .chain((inner) =>
    fc
      .tuple(
        fc.double({ min: MIN_SPEED, max: MAX_SPEED, noNaN: true }),
        fc.double({ min: MIN_SPEED, max: MAX_SPEED, noNaN: true }),
      )
      .map(([a, b]) => {
        const xs = [...new Set(inner.map((p) => p.x))].sort((p, q) => p - q);
        const points = [{ x: 0, v: a }];
        for (const x of xs) points.push({ x, v: inner.find((p) => p.x === x)?.v ?? 1 });
        points.push({ x: 1, v: b });
        return points;
      }),
  )
  .filter((points) => curveProblem(points) === null);

describe("the time map", () => {
  it("is the identity at speed 1 and a straight line at a constant speed", () => {
    const one: ClipTiming = { span: 3 * S, duration: 3 * S };
    expect(sourceOffset(one, 1_234_567)).toBe(1_234_567);
    expect(clipOffset(one, 1_234_567)).toBe(1_234_567);
    const double: ClipTiming = { span: 4 * S, duration: 2 * S };
    expect(sourceOffset(double, S)).toBe(2 * S);
    expect(clipOffset(double, 3 * S)).toBe(1.5 * S);
    expect(speedAtTime(double, S)).toBe(2);
    const frozen: ClipTiming = { span: 0, duration: 2 * S };
    expect(sourceOffset(frozen, S)).toBe(0);
  });

  it("integrates a curve: a flat curve is its speed, and log-linear segments take their closed form", () => {
    expect(
      curveLength([
        { x: 0, v: 2 },
        { x: 1, v: 2 },
      ]),
    ).toBeCloseTo(0.5, 12);
    // From 1× to 4× the mean of 1 / v is (1 - 1/4) / ln 4.
    expect(
      curveLength([
        { x: 0, v: 1 },
        { x: 1, v: 4 },
      ]),
    ).toBeCloseTo(0.75 / Math.log(4), 12);
    // Symmetric in log space: 0.25× → 1× takes 4 times as long as 1× → 4×.
    const up = curveLength([
      { x: 0, v: 1 },
      { x: 1, v: 4 },
    ]);
    const down = curveLength([
      { x: 0, v: 0.25 },
      { x: 1, v: 1 },
    ]);
    expect(down / up).toBeCloseTo(4, 12);
    // Numerical integration agrees.
    const points = SPEED_PRESETS[0]?.points ?? [];
    let sum = 0;
    const n = 200_000;
    for (let i = 0; i < n; i++) sum += 1 / speedAt(points, (i + 0.5) / n) / n;
    expect(curveLength(points)).toBeCloseTo(sum, 6);
  });

  it.each(SPEED_PRESETS.map((p) => [p.id, p.points] as const))(
    "%s: is valid, runs end to end, increases strictly and round-trips",
    (_, points) => {
      expect(curveProblem(points)).toBeNull();
      const timing = curved(points);
      expect(sourceOffset(timing, 0)).toBe(0);
      expect(sourceOffset(timing, timing.duration)).toBe(timing.span);
      expect(clipOffset(timing, timing.span)).toBe(timing.duration);
      let previous = -1;
      const steps = 4_000;
      for (let i = 0; i <= steps; i++) {
        const t = (timing.duration * i) / steps;
        const s = sourceOffset(timing, t);
        expect(s).toBeGreaterThan(previous);
        previous = s;
        // Round trip within a flick (1/705,600,000 s) both ways.
        expect(Math.abs(clipOffset(timing, s) - t)).toBeLessThan(1);
        const back = sourceOffset(timing, clipOffset(timing, (timing.span * i) / steps));
        expect(Math.abs(back - (timing.span * i) / steps)).toBeLessThan(1);
      }
    },
  );

  it("speed is the slope of the map", () => {
    for (const preset of SPEED_PRESETS) {
      const timing = curved(preset.points);
      for (const f of [0.1, 0.33, 0.5, 0.77, 0.95]) {
        const t = timing.duration * f;
        const dt = S / 1000;
        const slope = (sourceOffset(timing, t + dt) - sourceOffset(timing, t - dt)) / (2 * dt);
        expect(speedAtTime(timing, t)).toBeCloseTo(slope, 4);
      }
    }
  });

  it("random curves are monotonic and round-trip", () => {
    fc.assert(
      fc.property(arbitraryCurve, fc.double({ min: 0, max: 1, noNaN: true }), (points, f) => {
        const timing = curved(points);
        const t = timing.duration * f;
        const s = sourceOffset(timing, t);
        expect(Math.abs(clipOffset(timing, s) - t)).toBeLessThan(2);
        expect(sourceOffset(timing, t + S / 1000)).toBeGreaterThan(s);
      }),
      { numRuns: 2_000 },
    );
  });

  it("slicing a curve keeps the motion along it, also beyond its ends", () => {
    fc.assert(
      fc.property(
        arbitraryCurve,
        fc.double({ min: -0.5, max: 0.9, noNaN: true }),
        fc.double({ min: 0.05, max: 0.6, noNaN: true }),
        fc.double({ min: 0, max: 1, noNaN: true }),
        (points, x0, width, f) => {
          const x1 = x0 + width;
          const part = sliceCurve(points, x0, x1);
          expect(curveProblem(part)).toBeNull();
          // The time spent between two positions is the same on the whole and on the part.
          const x = x0 + width * f;
          const whole = { span: 1e9, duration: 1e9 * curveLength(points), curve: points };
          const t0 = clipOffset(whole, x0 * 1e9);
          const tx = clipOffset(whole, x * 1e9);
          const sliced = {
            span: width * 1e9,
            duration: width * 1e9 * curveLength(part),
            curve: part,
          };
          // A point closer than MIN_GAP (of the slice) to the slice's start or end is dropped, so
          // up to MIN_GAP × width of the source moves at a slightly different speed: at worst
          // MIN_GAP × width × 1e9 flicks of source read at MIN_SPEED (seed -1296497689 found
          // 1,000 flicks against the old fixed 1e-6 bound).
          const allowed = Math.max(1e9 * 1e-6, (MIN_GAP * width * 1e9) / MIN_SPEED);
          expect(Math.abs(clipOffset(sliced, (x - x0) * 1e9) - (tx - t0))).toBeLessThan(allowed);
        },
      ),
      { numRuns: 2_000 },
    );
  });

  it("refuses curves that are not usable", () => {
    expect(curveProblem([{ x: 0, v: 1 }])).toMatch(/two points/);
    expect(
      curveProblem([
        { x: 0.1, v: 1 },
        { x: 1, v: 1 },
      ]),
    ).toMatch(/start/);
    expect(
      curveProblem([
        { x: 0, v: 1 },
        { x: 0.9, v: 1 },
      ]),
    ).toMatch(/end/);
    expect(
      curveProblem([
        { x: 0, v: 1 },
        { x: 0.5, v: 0.01 },
        { x: 1, v: 1 },
      ]),
    ).toMatch(/speeds/);
    expect(
      curveProblem([
        { x: 0, v: 1 },
        { x: 0.5, v: 1 },
        { x: 0.5, v: 1 },
        { x: 1, v: 1 },
      ]),
    ).toMatch(/increase/);
  });
});
