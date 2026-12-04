// Text animators (S4.5): unit order and progress, slot timing, per-glyph states, and the
// determinism check (frame N cold equals frame N after frames 0..N-1).

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  activeTextAnimations,
  textGlyphStates,
  unitOrder,
  unitProgress,
  type ActiveTextAnimation,
  type GlyphUnit,
  type TextUnits,
} from "./text-animation";
import { Animator, ANIMATOR_ORDERS, ANIMATOR_UNITS, type AnimatorValue } from "./text-schema";

const SEC = 705_600_000;
const s = (seconds: number) => Math.round(seconds * SEC);

const animator = (extra: Partial<AnimatorValue>): AnimatorValue =>
  Animator.parse({
    properties: {
      opacity: [
        { t: 0, v: 0 },
        { t: 1, v: 1 },
      ],
    },
    ...extra,
  });

/** One line of `count` glyphs, 20 px apart, left to right, one character each, words of 3. */
function line(count: number, options: { rtl?: boolean; size?: number } = {}): TextUnits {
  const glyphs: GlyphUnit[] = Array.from({ length: count }, (_, i) => ({
    character: i,
    word: Math.floor(i / 3),
    line: 0,
    x: options.rtl ? (count - 1 - i) * 20 : i * 20,
    y: 0,
    width: 18,
    height: 40,
    size: options.size ?? 40,
  }));
  return { glyphs, characters: count, words: Math.ceil(count / 3), lines: 1 };
}

const at = (
  progress: number,
  animators: AnimatorValue[],
  slot: ActiveTextAnimation["slot"] = "in",
) => [{ slot, progress, animators }];

describe("unit order", () => {
  it("places units from 0 (first) to 1 (last)", () => {
    expect(unitOrder("forward", 5, 0)).toEqual([0, 0.25, 0.5, 0.75, 1]);
    expect(unitOrder("backward", 5, 0)).toEqual([1, 0.75, 0.5, 0.25, 0]);
    expect(unitOrder("center", 5, 0)).toEqual([1, 0.5, 0, 0.5, 1]);
    expect(unitOrder("edges", 5, 0)).toEqual([0, 0.5, 1, 0.5, 0]);
    expect(unitOrder("forward", 1, 0)).toEqual([0]);
  });

  it("shuffles by its seed: the same seed the same order, every place once", () => {
    const a = unitOrder("random", 12, 7);
    expect(unitOrder("random", 12, 7)).toEqual(a);
    expect([...a].sort((x, y) => x - y)).toEqual(unitOrder("forward", 12, 0));
    expect(unitOrder("random", 12, 8)).not.toEqual(a);
  });
});

describe("unit progress", () => {
  it("runs every unit together with no spread, one after another with full spread", () => {
    const together = animator({ spread: 0 });
    expect([0, 0.5, 1].map((place) => unitProgress(together, place, 3, 0.4, false))).toEqual([
      0.4, 0.4, 0.4,
    ]);
    const apart = animator({ spread: 1 });
    // Three units, each a third of the time.
    expect(unitProgress(apart, 0, 3, 1 / 6, false)).toBeCloseTo(0.5);
    expect(unitProgress(apart, 0.5, 3, 1 / 6, false)).toBe(0);
    expect(unitProgress(apart, 0.5, 3, 0.5, false)).toBeCloseTo(0.5);
    expect(unitProgress(apart, 1, 3, 0.9, false)).toBeCloseTo(0.7);
  });

  it("keeps to the animator's stretch of the slot", () => {
    const late = animator({ start: 0.5, end: 1 });
    expect(unitProgress(late, 0, 1, 0.25, false)).toBe(0);
    expect(unitProgress(late, 0, 1, 0.75, false)).toBeCloseTo(0.5);
  });

  it("repeats in a loop, each unit at its own phase", () => {
    const wave = animator({ spread: 0.5 });
    const first = unitProgress(wave, 0, 4, 0.1, true);
    const last = unitProgress(wave, 1, 4, 0.1, true);
    expect(first).toBeGreaterThan(0);
    expect(first).not.toBeCloseTo(last);
    for (const p of [0, 0.3, 0.7, 0.99]) {
      const u = unitProgress(wave, 0.5, 4, p, true);
      expect(u).toBeGreaterThanOrEqual(0);
      expect(u).toBeLessThanOrEqual(1);
    }
  });
});

describe("slots over a clip", () => {
  const use = { duration: s(1), animators: [animator({})] };

  it("runs in at the start, out at the end and the loop throughout", () => {
    const slots = { in: use, out: use, loop: { ...use, duration: s(2) } };
    expect(activeTextAnimations(slots, s(0.5), s(5)).map((a) => [a.slot, a.progress])).toEqual([
      ["in", 0.5],
      ["loop", 0.25],
    ]);
    expect(activeTextAnimations(slots, s(2.5), s(5)).map((a) => [a.slot, a.progress])).toEqual([
      ["loop", 0.25],
    ]);
    expect(activeTextAnimations(slots, s(4.5), s(5)).map((a) => [a.slot, a.progress])).toEqual([
      ["loop", 0.25],
      ["out", 0.5],
    ]);
    expect(activeTextAnimations(slots, s(5), s(5))).toEqual([]);
  });

  it("shortens in and out in proportion on a short clip", () => {
    const slots = { in: { ...use, duration: s(3) }, out: use };
    // 2 s clip: in 1.5 s, out 0.5 s.
    expect(activeTextAnimations(slots, s(1.4), s(2)).map((a) => a.slot)).toEqual(["in"]);
    expect(activeTextAnimations(slots, s(1.5), s(2)).map((a) => [a.slot, a.progress])).toEqual([
      ["out", 0],
    ]);
  });

  it("names a pack item with its pinned hash", () => {
    const slots = { in: { duration: s(1), pack: "a.b", item: "rise", version: "1.0.0" } };
    expect(
      activeTextAnimations(slots, 0, s(2), [{ id: "a.b", version: "1.0.0", hash: "sha256-X" }]),
    ).toEqual([{ slot: "in", progress: 0, item: "a.b/rise@1.0.0", hash: "sha256-X" }]);
  });
});

describe("glyph states", () => {
  it("fades characters in, in reading order", () => {
    const fade = animator({ spread: 1 });
    const units = line(4);
    expect(textGlyphStates(units, at(0, [fade])).map((g) => g.opacity)).toEqual([0, 0, 0, 0]);
    expect(textGlyphStates(units, at(1, [fade])).map((g) => g.opacity)).toEqual([1, 1, 1, 1]);
    const mid = textGlyphStates(units, at(0.5, [fade])).map((g) => g.opacity);
    expect(mid[0]).toBe(1);
    expect(mid[3]).toBe(0);
  });

  it("follows logical order in a right-to-left line: the first character read goes first", () => {
    const fade = animator({ spread: 1 });
    const ltr = textGlyphStates(line(5), at(0.3, [fade])).map((g) => g.opacity);
    const rtl = textGlyphStates(line(5, { rtl: true }), at(0.3, [fade])).map((g) => g.opacity);
    // Same opacity per character whatever the direction; on screen the RTL one starts at the right.
    expect(rtl).toEqual(ltr);
    expect(rtl[0]).toBeGreaterThan(rtl[4] ?? 1);
  });

  it("animates line by line, top first, on several lines", () => {
    const units: TextUnits = {
      glyphs: [0, 1, 2, 3].map((i) => ({
        character: i,
        word: i,
        line: i < 2 ? 0 : 1,
        x: (i % 2) * 20,
        y: i < 2 ? 0 : 50,
        width: 18,
        height: 40,
        size: 40,
      })),
      characters: 4,
      words: 4,
      lines: 2,
    };
    const byLine = animator({ unit: "line", spread: 1 });
    expect(textGlyphStates(units, at(0.25, [byLine])).map((g) => g.opacity)).toEqual([
      0.5, 0.5, 0, 0,
    ]);
  });

  it("moves in em, and scales and turns about the unit's centre", () => {
    const slide = Animator.parse({
      unit: "word",
      properties: {
        position: [{ t: 0, v: [0, 1] }],
        scale: [{ t: 0, v: 2 }],
      },
    });
    const units = line(3, { size: 50 });
    const [first, , last] = textGlyphStates(units, at(0, [slide]));
    // The word spans 0..58, centre 29; a glyph's left edge x maps to 29 + 2 (x - 29).
    const apply = (m: number[], x: number, y: number) => [
      (m[0] ?? 0) * x + (m[2] ?? 0) * y + (m[4] ?? 0),
      (m[1] ?? 0) * x + (m[3] ?? 0) * y + (m[5] ?? 0),
    ];
    expect(apply(first?.matrix ?? [], 0, 20)).toEqual([-29, 20 + 50]);
    expect(apply(last?.matrix ?? [], 58, 20)).toEqual([87, 20 + 50]);
  });

  it("mixes colours one animator after another, and draws boxes", () => {
    const red = Animator.parse({ unit: "all", properties: { fill: [{ t: 0, v: "#ff000080" }] } });
    const blue = Animator.parse({
      unit: "all",
      properties: { fill: [{ t: 0, v: "#0000ff80" }], box: [{ t: 0, v: "#000000" }] },
    });
    const [one] = textGlyphStates(line(1), at(0, [red]));
    expect(one?.fill).toBe("#ff000080");
    expect(one?.box).toBeNull();
    const [two] = textGlyphStates(line(1), at(0, [red, blue]));
    // Half way to red, then half way to blue: a quarter red, half blue, three quarters in all.
    expect(two?.fill).toBe("#5500aac0");
    expect(two?.box).toBe("#000000ff");
  });

  it("draws a pack item's animators only when they resolve", () => {
    const active: ActiveTextAnimation[] = [
      { slot: "in", progress: 0, item: "a.b/rise@1.0.0", hash: "sha256-X" },
    ];
    expect(textGlyphStates(line(2), active).map((g) => g.opacity)).toEqual([1, 1]);
    const resolve = (item: string, hash: string) =>
      item === "a.b/rise@1.0.0" && hash === "sha256-X" ? [animator({})] : undefined;
    expect(textGlyphStates(line(2), active, resolve).map((g) => g.opacity)).toEqual([0, 0]);
  });
});

// --- determinism ---

const keyArb = <V>(value: fc.Arbitrary<V>) =>
  fc
    .array(
      fc.record({
        t: fc.double({ min: 0, max: 1, noNaN: true }),
        v: value,
        ease: fc.constantFrom("linear", "hold", "easeIn", "easeOut", "easeInOut", [
          0.3, 1.6, 0.6, 1,
        ] as const),
      }),
      { minLength: 1, maxLength: 4 },
    )
    .map((keys) => [...keys].sort((a, b) => a.t - b.t));

const animatorArb: fc.Arbitrary<AnimatorValue> = fc
  .record({
    unit: fc.constantFrom(...ANIMATOR_UNITS),
    order: fc.constantFrom(...ANIMATOR_ORDERS),
    seed: fc.nat(),
    start: fc.double({ min: 0, max: 0.5, noNaN: true }),
    end: fc.double({ min: 0.6, max: 1, noNaN: true }),
    spread: fc.double({ min: 0, max: 1, noNaN: true }),
    properties: fc.record(
      {
        position: keyArb(
          fc.tuple(
            fc.double({ min: -3, max: 3, noNaN: true }),
            fc.double({ min: -3, max: 3, noNaN: true }),
          ),
        ),
        scale: keyArb(fc.double({ min: 0, max: 3, noNaN: true })),
        rotation: keyArb(fc.double({ min: -720, max: 720, noNaN: true })),
        opacity: keyArb(fc.double({ min: 0, max: 1, noNaN: true })),
        fill: keyArb(fc.constantFrom("#ff0000", "#00ff0080", "#ffffff00")),
        blur: keyArb(fc.double({ min: 0, max: 2, noNaN: true })),
      },
      { requiredKeys: ["opacity"] },
    ),
  })
  .map((raw) => Animator.parse(raw));

const unitsArb: fc.Arbitrary<TextUnits> = fc.integer({ min: 1, max: 30 }).chain((count) =>
  fc
    .record({
      lineBreaks: fc.array(fc.boolean(), { minLength: count, maxLength: count }),
      rtl: fc.boolean(),
    })
    .map(({ lineBreaks, rtl }) => {
      let lineIndex = 0;
      const glyphs = lineBreaks.map((breaks, i) => {
        if (breaks && i > 0) lineIndex++;
        return {
          character: i,
          word: Math.floor(i / 2),
          line: lineIndex,
          x: rtl ? -i * 20 : i * 20,
          y: lineIndex * 50,
          width: 18,
          height: 40,
          size: 40,
        };
      });
      return { glyphs, characters: count, words: Math.ceil(count / 2), lines: lineIndex + 1 };
    }),
);

describe("determinism", () => {
  it("frame N cold equals frame N after frames 0..N-1, and every value is finite", () => {
    fc.assert(
      fc.property(
        unitsArb,
        fc.array(animatorArb, { minLength: 1, maxLength: 3 }),
        fc.constantFrom("in", "out", "loop") as fc.Arbitrary<"in" | "out" | "loop">,
        fc.integer({ min: 1, max: 40 }),
        (units, animators, slot, frames) => {
          const duration = s(2);
          const slots = { [slot]: { duration: s(1), animators } };
          const frame = Math.round(SEC / 30);
          const stateAt = (n: number) =>
            textGlyphStates(units, activeTextAnimations(slots, n * frame, duration));
          const cold = JSON.stringify(stateAt(frames));
          for (let n = 0; n < frames; n++) stateAt(n);
          const warm = stateAt(frames);
          expect(JSON.stringify(warm)).toBe(cold);
          for (const g of warm) {
            for (const v of [...g.matrix, g.opacity, g.blur]) expect(Number.isFinite(v)).toBe(true);
            expect(g.opacity).toBeGreaterThanOrEqual(0);
            expect(g.opacity).toBeLessThanOrEqual(1);
          }
        },
      ),
      { numRuns: 300 },
    );
  });

  it("orders units by reading order, so a right-to-left text animates like its mirror", () => {
    fc.assert(
      fc.property(
        unitsArb,
        fc.array(animatorArb, { minLength: 1, maxLength: 3 }),
        fc.integer({ min: 0, max: 60 }),
        (units, animators, n) => {
          const mirrored = { ...units, glyphs: units.glyphs.map((g) => ({ ...g, x: -g.x })) };
          const active = activeTextAnimations(
            { in: { duration: s(1), animators } },
            (n * SEC) / 30,
            s(3),
          );
          const a = textGlyphStates(units, active);
          const b = textGlyphStates(mirrored, active);
          // Everything but the horizontal geometry is the same glyph for glyph.
          expect(b.map((g) => [g.opacity, g.fill, g.blur])).toEqual(
            a.map((g) => [g.opacity, g.fill, g.blur]),
          );
        },
      ),
      { numRuns: 300 },
    );
  });
});
