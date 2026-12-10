// Before-first and after-last behaviours (schema version 19, S5.2): hold, loop, ping-pong and
// continue, evaluated in closed form by `valueAt`, and kept through the edits that move keys.

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  behaviourOf,
  insertKey,
  placeBehaviour,
  shiftKeys,
  valueAt,
  type Behaviour,
  type Ease,
  type Key,
} from "./keyframes";
import { Keys } from "./components";

const S = 705_600_000;
const F = S / 60; // a frame at 60 fps (whole flicks)

const ease = fc.constantFrom<Ease>("linear", "auto", "bezier", "hold");
/** 2-5 keys at whole frames, with values and eases; time 0 may not be the first key. */
const keyList = fc
  .uniqueArray(fc.integer({ min: 0, max: 600 }), { minLength: 2, maxLength: 5 })
  .chain((frames) =>
    fc.tuple(
      ...frames
        .sort((a, b) => a - b)
        .map((frame) =>
          fc.record({
            t: fc.constant(frame * F),
            v: fc.double({ min: -100, max: 100, noNaN: true }),
            ease,
          }),
        ),
    ),
  )
  .map((keys) => keys.map((k) => ({ ...k }) as Key));

const withEnds = (keys: Key[], before?: Behaviour, after?: Behaviour): Key[] =>
  placeBehaviour(
    keys.map((k) => ({ ...k })),
    { before: before ?? "hold", after: after ?? "hold" },
  );

describe("loop", () => {
  it("is exact at every loop boundary and repeats every cycle bit for bit", () => {
    fc.assert(
      fc.property(
        keyList,
        fc.integer({ min: 1, max: 50 }),
        fc.integer({ min: 0, max: 10_000 }),
        (raw, k, r) => {
          const keys = withEnds(raw, "loop", "loop");
          const first = keys[0] as Key;
          const last = keys[keys.length - 1] as Key;
          const period = last.t - first.t;
          // Every boundary after the keys is the last key's value, exactly, as the last key is.
          expect(Object.is(valueAt(keys, last.t + k * period), last.v)).toBe(true);
          // Every boundary before the keys is the first key's value.
          expect(Object.is(valueAt(keys, first.t - k * period), first.v)).toBe(true);
          // Any moment of a later cycle equals the same moment of the keys (cycles after the
          // keys run (first, last], cycles before them [first, last)).
          const d = Math.floor((r / 10_000) * (period - 1));
          const late = last.t - d;
          expect(Object.is(valueAt(keys, late + k * period), valueAt(keys, late))).toBe(true);
          const early = first.t + d;
          expect(Object.is(valueAt(keys, early - k * period), valueAt(keys, early))).toBe(true);
        },
      ),
      { numRuns: 2_000 },
    );
  });

  it("runs from the first value again just after the last key", () => {
    const keys = withEnds(
      [
        { t: 0, v: 0, ease: "linear" },
        { t: S, v: 10, ease: "linear" },
      ],
      undefined,
      "loop",
    );
    expect(valueAt(keys, S)).toBe(10);
    expect(valueAt(keys, S + S / 4)).toBe(2.5);
    expect(valueAt(keys, S + 1)).toBeCloseTo(0, 6);
    expect(valueAt(keys, 2 * S)).toBe(10);
    expect(valueAt(keys, -S / 2)).toBe(0); // before: hold
  });
});

describe("ping-pong", () => {
  it("meets the end values at every boundary, exactly", () => {
    fc.assert(
      fc.property(keyList, fc.integer({ min: 1, max: 50 }), (raw, k) => {
        const keys = withEnds(raw, "pingPong", "pingPong");
        const first = keys[0] as Key;
        const last = keys[keys.length - 1] as Key;
        const period = last.t - first.t;
        // After the keys: back at the first value after one run, the last after two...
        expect(Object.is(valueAt(keys, last.t + k * period), k % 2 ? first.v : last.v)).toBe(true);
        // ...and before them the other way round.
        expect(Object.is(valueAt(keys, first.t - k * period), k % 2 ? last.v : first.v)).toBe(true);
      }),
      { numRuns: 2_000 },
    );
  });

  it("runs back the way it came, mirrored about the last key", () => {
    fc.assert(
      fc.property(keyList, fc.integer({ min: 0, max: 10_000 }), (raw, r) => {
        const keys = withEnds(raw, undefined, "pingPong");
        const first = keys[0] as Key;
        const last = keys[keys.length - 1] as Key;
        const d = Math.floor((r / 10_000) * (last.t - first.t));
        expect(Object.is(valueAt(keys, last.t + d), valueAt(keys, last.t - d))).toBe(true);
      }),
      { numRuns: 2_000 },
    );
  });
});

describe("continue", () => {
  it("goes on along a straight span's slope at both ends", () => {
    const keys = withEnds(
      [
        { t: S, v: 10, ease: "linear" },
        { t: 2 * S, v: 20, ease: "linear" },
      ],
      "continue",
      "continue",
    );
    expect(valueAt(keys, 3 * S)).toBeCloseTo(30, 9);
    expect(valueAt(keys, 0)).toBeCloseTo(0, 9);
  });

  it("leaves an eased end at its handle's slope, and a held span stays put", () => {
    const eased = withEnds(
      [
        { t: 0, v: 0, ease: "bezier", out: [S / 3, 0] },
        { t: S, v: 10, ease: "bezier", in: [-S / 3, -0.5] },
      ],
      "continue",
      "continue",
    );
    // Before: the handle is flat, so the value stays; after: progress 1.5 per unit time.
    expect(valueAt(eased, -S)).toBeCloseTo(0, 9);
    expect(valueAt(eased, 2 * S)).toBeCloseTo(10 + 15, 6);
    const held = withEnds(
      [
        { t: 0, v: 3, ease: "hold" },
        { t: S, v: 7, ease: "hold" },
      ],
      "continue",
      "continue",
    );
    expect(valueAt(held, 5 * S)).toBe(7);
  });

  it("continues pairs component by component", () => {
    const keys = withEnds(
      [
        { t: 0, v: [0, 100], ease: "linear" },
        { t: S, v: [10, 50], ease: "linear" },
      ],
      undefined,
      "continue",
    );
    const v = valueAt(keys, 2 * S) as number[];
    expect(v[0]).toBeCloseTo(20, 9);
    expect(v[1]).toBeCloseTo(0, 9);
  });

  it("is continuous at the ends of any list", () => {
    fc.assert(
      fc.property(keyList, (raw) => {
        const keys = withEnds(raw, "continue", "continue");
        const first = keys[0] as Key;
        const last = keys[keys.length - 1] as Key;
        expect(Math.abs((valueAt(keys, last.t + 1) as number) - (last.v as number))).toBeLessThan(
          1e-3,
        );
        expect(Math.abs((valueAt(keys, first.t - 1) as number) - (first.v as number))).toBeLessThan(
          1e-3,
        );
      }),
      { numRuns: 1_000 },
    );
  });
});

describe("one key, and hold", () => {
  it("a single key is constant whatever its behaviour", () => {
    const keys: Key[] = [{ t: S, v: 4, ease: "auto", before: "loop", after: "continue" }];
    expect(valueAt(keys, 0)).toBe(4);
    expect(valueAt(keys, 9 * S)).toBe(4);
  });

  it("without a behaviour the end values hold, as before version 19", () => {
    fc.assert(
      fc.property(keyList, fc.integer({ min: 1, max: 1_000 }), (keys, d) => {
        const first = keys[0] as Key;
        const last = keys[keys.length - 1] as Key;
        expect(valueAt(keys, first.t - d * F)).toBe(first.v);
        expect(valueAt(keys, last.t + d * F)).toBe(last.v);
      }),
      { numRuns: 500 },
    );
  });
});

describe("edits keep the behaviour on the end keys", () => {
  it("inserting inside the keys keeps the looped motion everywhere", () => {
    fc.assert(
      fc.property(
        keyList,
        fc.integer({ min: 0, max: 10_000 }),
        fc.array(fc.integer({ min: -2_000, max: 2_000 }), { minLength: 5, maxLength: 5 }),
        (raw, r, samples) => {
          const keys = withEnds(raw, "pingPong", "loop");
          const first = keys[0] as Key;
          const last = keys[keys.length - 1] as Key;
          const at = first.t + Math.round((r / 10_000) * (last.t - first.t));
          const next = insertKey(keys, at);
          expect(behaviourOf(next)).toEqual({ before: "pingPong", after: "loop" });
          expect(Keys.safeParse({ x: next }).success).toBe(true);
          for (const s of samples) {
            const t = first.t + s * F;
            const a = valueAt(keys, t) as number;
            const b = valueAt(next, t) as number;
            expect(Math.abs(a - b)).toBeLessThan(1e-6);
          }
        },
      ),
      { numRuns: 1_000 },
    );
  });

  it("a key added past the last one makes the cycle longer and carries `after`", () => {
    const keys = withEnds(
      [
        { t: 0, v: 0, ease: "linear" },
        { t: S, v: 10, ease: "linear" },
      ],
      "loop",
      "loop",
    );
    const next = insertKey(keys, 1.5 * S);
    expect(next.map((k) => k.t)).toEqual([0, S, 1.5 * S]);
    expect(next[0]?.before).toBe("loop");
    expect(next[2]?.after).toBe("loop");
    expect(next[1]?.after).toBeUndefined();
    // It takes the value shown there (the loop's).
    expect(next[2]?.v).toBe(5);
  });

  it("a trim past the first key keeps every key of a cycling list, and the motion", () => {
    fc.assert(
      fc.property(
        keyList,
        fc.constantFrom<Behaviour>("loop", "pingPong", "continue"),
        fc.integer({ min: 1, max: 400 }),
        (raw, behaviour, cut) => {
          const keys = withEnds(raw, undefined, behaviour);
          const by = cut * F;
          const shifted = shiftKeys(keys, by);
          expect(shifted).toHaveLength(keys.length);
          expect(behaviourOf(shifted).after).toBe(behaviour);
          for (let t = 0; t < 600 * F; t += 37 * F)
            expect(Object.is(valueAt(shifted, t), valueAt(keys, t + by))).toBe(true);
        },
      ),
      { numRuns: 1_000 },
    );
  });

  it("the schema refuses a behaviour on a key in the middle", () => {
    const bad: Key[] = [
      { t: 0, v: 0, ease: "linear" },
      { t: S, v: 1, ease: "linear", after: "loop" },
      { t: 2 * S, v: 2, ease: "linear" },
    ];
    expect(Keys.safeParse({ x: bad }).success).toBe(false);
    expect(Keys.safeParse({ x: placeBehaviour(bad) }).success).toBe(true);
  });
});
