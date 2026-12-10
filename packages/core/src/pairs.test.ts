import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { applyEase, insertKey, valueAt, type Ease, type Key } from "./keyframes";
import { axisField, axisOf, joinKeys, pairAt, separateKeys } from "./pairs";

const S = 705_600_000;

const ease = fc.constantFrom<Ease>("linear", "auto", "bezier", "hold");
const handle = (sign: 1 | -1) =>
  fc
    .tuple(
      fc.double({ min: 0, max: 0.45, noNaN: true }),
      fc.double({ min: -0.6, max: 1.2, noNaN: true }),
    )
    .map(([dt, dp]) => [Math.round(sign * dt * S), sign * dp] as [number, number]);
const value = fc.double({ min: -100, max: 100, noNaN: true });

/** A pair's keys, as stored (whole-flick handle times). */
const pairKeys = fc
  .uniqueArray(fc.integer({ min: 0, max: 600 }), { minLength: 1, maxLength: 6 })
  .chain((frames) =>
    fc.tuple(
      ...frames
        .sort((a, b) => a - b)
        .map((frame) =>
          fc.record({
            t: fc.constant((frame * S) / 60),
            v: fc.tuple(value, value),
            ease,
            in: fc.option(handle(-1), { nil: undefined }),
            out: fc.option(handle(1), { nil: undefined }),
          }),
        ),
    ),
  )
  .map((keys) =>
    keys.map((k) => {
      const key: Key = { t: k.t, v: [...k.v], ease: k.ease };
      if (k.in) key.in = k.in;
      if (k.out) key.out = k.out;
      return key;
    }),
  );

/** 241 times over the keys and a second either side. */
const samples = (keys: readonly Key[]) => {
  const first = (keys[0]?.t ?? 0) - S;
  const last = (keys[keys.length - 1]?.t ?? 0) + S;
  return Array.from({ length: 241 }, (_, i) => Math.round(first + ((last - first) * i) / 240));
};

/** Values go up to ±100; whole-flick handle times move a curve by far less than this. */
const TOLERANCE = 1e-5;

const close = (a: readonly number[], b: readonly number[]) =>
  a.every((v, i) => Math.abs(v - (b[i] ?? NaN)) <= TOLERANCE);

const transformWith = (keys: Record<string, Key[]>, separated: boolean) => ({
  type: "transform",
  position: [0.25, -0.5],
  keys,
  ...(separated ? { separated: ["position"] } : {}),
});

describe("axis fields", () => {
  it("names the axes of a pair", () => {
    expect(axisOf("position.x")).toEqual({ pair: "position", index: 0 });
    expect(axisOf("scale.y")).toEqual({ pair: "scale", index: 1 });
    expect(axisOf("position")).toBeNull();
    expect(axisOf("style.size")).toBeNull();
    expect(axisField("anchor", 1)).toBe("anchor.y");
  });
});

describe("separating and rejoining keep the motion", () => {
  it("each axis alone moves exactly as its element did", () => {
    fc.assert(
      fc.property(pairKeys, (keys) => {
        const [xs, ys] = separateKeys(keys);
        expect(xs.map((k) => k.t)).toEqual(keys.map((k) => k.t));
        for (const t of samples(keys)) {
          const pair = valueAt(keys, t) as number[];
          expect(close([valueAt(xs, t) as number, valueAt(ys, t) as number], pair)).toBe(true);
        }
      }),
      { numRuns: 1500 },
    );
  });

  it("separating then rejoining gives the same motion at every sampled time", () => {
    fc.assert(
      fc.property(pairKeys, (keys) => {
        const [xs, ys] = separateKeys(keys);
        const joined = joinKeys(xs, ys, [0, 0]);
        expect(joined.ok).toBe(true);
        if (!joined.ok || !joined.keys) return;
        for (const t of samples(keys))
          expect(close(valueAt(joined.keys, t) as number[], valueAt(keys, t) as number[])).toBe(
            true,
          );
      }),
      { numRuns: 1500 },
    );
  });

  it("a key added to one axis alone still rejoins, keeping the motion", () => {
    let refused = 0;
    fc.assert(
      fc.property(pairKeys, fc.integer({ min: -30, max: 630 }), (keys, frame) => {
        const [xs, ys] = separateKeys(keys);
        const t = (frame * S) / 60;
        const more = insertKey(xs, t);
        const joined = joinKeys(more, ys, [0, 0]);
        refused += joined.ok ? 0 : 1;
        if (!joined.ok || !joined.keys) return;
        for (const at of samples(keys)) {
          const want = [valueAt(more, at) as number, valueAt(ys, at) as number];
          expect(close(valueAt(joined.keys, at) as number[], want)).toBe(true);
        }
      }),
      { numRuns: 1000 },
    );
    // Splitting a span the same way on both axes gives them the same shapes again; the rare
    // exception is a span whose curve returns to its start, which cannot be split exactly.
    expect(refused).toBeLessThan(20);
  });

  it("an axis without keys rejoins as its stored element", () => {
    const xs: Key[] = [
      { t: 0, v: 0, ease: "auto" },
      { t: S, v: 1, ease: "auto" },
      { t: 2 * S, v: 0.5, ease: "auto" },
    ];
    const joined = joinKeys(xs, undefined, [7, 3]);
    if (!joined.ok || !joined.keys) throw new Error("not joined");
    for (const t of samples(xs)) {
      const v = valueAt(joined.keys, t) as number[];
      expect(v[1]).toBe(3);
      expect(Math.abs((v[0] as number) - (valueAt(xs, t) as number))).toBeLessThan(TOLERANCE);
    }
    expect(joinKeys(undefined, undefined, [0, 0])).toEqual({ ok: true, keys: null });
  });

  it("refuses axes that move with different timing in the same span", () => {
    const xs: Key[] = [
      { t: 0, v: 0, ease: "linear" },
      { t: S, v: 1, ease: "linear" },
    ];
    const ys = applyEase(xs, 0, "ease-in-out");
    expect(joinKeys(xs, ys, [0, 0])).toEqual({ ok: false, at: 0 });
    // The same timing, different values: fine.
    const scaled = xs.map((k) => ({ ...k, v: (k.v as number) * 3 }));
    expect(joinKeys(xs, scaled, [0, 0]).ok).toBe(true);
  });

  it("keeps the behaviour outside the keys through separating and rejoining (S5.2)", () => {
    const keys: Key[] = [
      { t: 0, v: [0, 0], ease: "linear", before: "pingPong" },
      { t: S, v: [1, 2], ease: "linear" },
      { t: 2 * S, v: [0.5, 1], ease: "linear", after: "loop" },
    ];
    const [xs, ys] = separateKeys(keys);
    expect([xs[0]?.before, xs[2]?.after, ys[0]?.before, ys[2]?.after]).toEqual([
      "pingPong",
      "loop",
      "pingPong",
      "loop",
    ]);
    const joined = joinKeys(xs, ys, [0, 0]);
    if (!joined.ok || !joined.keys) throw new Error("not joined");
    for (const t of [-1.3 * S, -0.2 * S, 2.4 * S, 3.7 * S, 5.1 * S]) {
      const a = valueAt(keys, t) as number[];
      const b = valueAt(joined.keys, t) as number[];
      expect(Math.abs((a[0] as number) - (b[0] as number))).toBeLessThan(TOLERANCE);
      expect(Math.abs((a[1] as number) - (b[1] as number))).toBeLessThan(TOLERANCE);
    }
  });

  it("refuses axes that behave differently outside their keys", () => {
    const xs: Key[] = [
      { t: 0, v: 0, ease: "linear" },
      { t: S, v: 1, ease: "linear", after: "loop" },
    ];
    const ys: Key[] = [
      { t: 0, v: 0, ease: "linear" },
      { t: S, v: 1, ease: "linear" },
    ];
    expect(joinKeys(xs, ys, [0, 0])).toEqual({ ok: false, at: S });
    // Both loop, but over different spans: one list cannot cycle like both.
    const longer: Key[] = [...ys.slice(0, 1), { t: 2 * S, v: 1, ease: "linear", after: "loop" }];
    expect(joinKeys(xs, longer, [0, 0])).toEqual({ ok: false, at: S });
    // An axis without keys takes the keyed axis's behaviour.
    const alone = joinKeys(xs, undefined, [0, 5]);
    expect(alone.ok && alone.keys?.[1]?.after).toBe("loop");
  });

  it("pairAt reads either form", () => {
    const keys: Key[] = [
      { t: 0, v: [0, 0], ease: "linear" },
      { t: S, v: [1, 2], ease: "linear" },
    ];
    const [xs, ys] = separateKeys(keys);
    const whole = transformWith({ position: keys }, false);
    const split = transformWith({ "position.x": xs, "position.y": ys }, true);
    expect(pairAt(whole, "position", S / 2)).toEqual([0.5, 1]);
    expect(pairAt(split, "position", S / 2)).toEqual([0.5, 1]);
    // An axis without keys keeps the stored element.
    const half = transformWith({ "position.x": xs }, true);
    expect(pairAt(half, "position", S / 2)).toEqual([0.5, -0.5]);
    expect(pairAt(transformWith({}, false), "position", 0)).toEqual([0.25, -0.5]);
  });
});
