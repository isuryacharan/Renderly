// Style runs under random edits (fast-check): after any sequence of content edits and range
// styles, the runs keep the run rules and style every code unit exactly as a plain per-character
// model says.

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  applyEdit,
  diffText,
  editRuns,
  mergeStyle,
  normaliseRuns,
  runsProblem,
  sameStyle,
  splitsPair,
  styleRange,
  type TextEdit,
} from "./text";
import type { RunStyleValue, TextRunValue } from "./text-schema";

const PATCHES: RunStyleValue[] = [
  { size: 10 },
  { size: 20 },
  { font: { weight: 700 } },
  { font: { italic: true } },
  { fill: { color: "#ff0000" } },
  { fill: { kind: "linear" } },
  { case: "upper" },
  { strokes: [{ color: "#000000", width: 2, join: "round", position: "outside" }] },
];
const CLEARABLE = ["size", "font", "fill", "case", "strokes", "font.weight", "fill.color"];

/** The style of each code unit, from runs. */
function perUnit(length: number, runs: readonly TextRunValue[]): RunStyleValue[] {
  const out: RunStyleValue[] = new Array<RunStyleValue>(length).fill({});
  for (const run of runs) for (let c = run.start; c < run.end; c++) out[c] = run.style;
  return out;
}

function prune(style: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(style)) {
    if (v && typeof v === "object" && !Array.isArray(v)) {
      const inner = prune(v as Record<string, unknown>);
      if (Object.keys(inner).length > 0) out[k] = inner;
    } else if (v !== undefined) out[k] = v;
  }
  return out;
}

function removeFromModel(style: Record<string, unknown>, path: string): Record<string, unknown> {
  const copy = JSON.parse(JSON.stringify(style)) as Record<string, unknown>;
  const [head, tail] = path.split(".") as [string, string | undefined];
  if (tail === undefined) Reflect.deleteProperty(copy, head);
  else {
    const inner = copy[head];
    if (inner && typeof inner === "object" && !Array.isArray(inner))
      Reflect.deleteProperty(inner as Record<string, unknown>, tail);
  }
  return prune(copy);
}

// U+1F600 and U+1F601 share their first code unit, U+1F600 and U+1F200 their second: diffs must
// not cut either pair.
const CHARS = ["a", "b", " ", "é", "\u{1F600}", "\u{1F601}", "\u{1F200}", "ש"];
const textArb = fc.array(fc.constantFrom(...CHARS), { maxLength: 12 }).map((a) => a.join(""));

type Op =
  | { kind: "edit"; a: number; b: number; insert: string }
  | { kind: "style"; a: number; b: number; patch: number; clear: number[] }
  | { kind: "replace"; to: string };

const opArb: fc.Arbitrary<Op> = fc.oneof(
  fc.record({
    kind: fc.constant("edit" as const),
    a: fc.nat(40),
    b: fc.nat(40),
    insert: textArb,
  }),
  fc.record({
    kind: fc.constant("style" as const),
    a: fc.nat(40),
    b: fc.nat(40),
    patch: fc.nat(PATCHES.length - 1),
    clear: fc.array(fc.nat(CLEARABLE.length - 1), { maxLength: 2 }),
  }),
  fc.record({ kind: fc.constant("replace" as const), to: textArb }),
);

/** Moves an offset off the middle of a surrogate pair. */
const settle = (text: string, at: number) => (splitsPair(text, at) ? at - 1 : at);

describe("style runs under random edits", () => {
  it("keep the run rules and match a per-character model", () => {
    fc.assert(
      fc.property(textArb, fc.array(opArb, { maxLength: 25 }), (initial, ops) => {
        let content = initial;
        let runs: TextRunValue[] = [];
        let model: Record<string, unknown>[] = Array.from({ length: content.length }, () => ({}));
        for (const op of ops) {
          if (op.kind === "style") {
            if (content.length === 0) continue;
            let start = settle(content, Math.min(op.a, op.b) % (content.length + 1));
            let end = settle(content, Math.max(op.a, op.b) % (content.length + 1));
            if (start > end) [start, end] = [end, start];
            const patch = PATCHES[op.patch] as RunStyleValue;
            const clear = op.clear.map((i) => CLEARABLE[i] as string);
            runs = styleRange(content, runs, start, end, patch, clear);
            for (let c = start; c < end; c++) {
              let own = model[c] as Record<string, unknown>;
              for (const path of clear) own = removeFromModel(own, path);
              model[c] = prune(mergeStyle(own, patch) as Record<string, unknown>);
            }
          } else {
            let edit: TextEdit;
            if (op.kind === "replace") edit = diffText(content, op.to);
            else {
              const start = settle(content, op.a % (content.length + 1));
              const end = settle(content, Math.max(start, op.b % (content.length + 1)));
              edit = { start, remove: Math.max(0, end - start), insert: op.insert };
            }
            // The model: inserted text takes the first replaced unit's style, else the one before,
            // else the one after.
            const from =
              edit.remove > 0
                ? model[edit.start]
                : edit.start > 0
                  ? model[edit.start - 1]
                  : model[edit.start];
            runs = editRuns(content, runs, edit);
            model = [
              ...model.slice(0, edit.start),
              ...Array.from({ length: edit.insert.length }, () => ({ ...(from ?? {}) })),
              ...model.slice(edit.start + edit.remove),
            ];
            content = applyEdit(content, edit);
          }
          expect(runsProblem(content, runs)).toBeNull();
          expect(model).toHaveLength(content.length);
          const styles = perUnit(content.length, runs);
          for (let c = 0; c < content.length; c++)
            expect(sameStyle(prune(styles[c] as Record<string, unknown>), model[c])).toBe(true);
        }
      }),
      { numRuns: 1500 },
    );
  });

  it("the edit between two texts turns one into the other without splitting a pair", () => {
    fc.assert(
      fc.property(textArb, textArb, (from, to) => {
        const edit = diffText(from, to);
        expect(applyEdit(from, edit)).toBe(to);
        expect(splitsPair(from, edit.start)).toBe(false);
        expect(splitsPair(from, edit.start + edit.remove)).toBe(false);
        expect(edit.remove).toBeGreaterThanOrEqual(0);
      }),
      { numRuns: 5000 },
    );
  });

  it("normalising is idempotent and leaves valid runs unchanged", () => {
    const runArb = fc.record({
      start: fc.nat(20),
      end: fc.nat(20),
      style: fc.constantFrom(...PATCHES, {}),
    });
    fc.assert(
      fc.property(textArb, fc.array(runArb, { maxLength: 8 }), (content, raw) => {
        const once = normaliseRuns(content, raw);
        expect(runsProblem(content, once)).toBeNull();
        expect(normaliseRuns(content, once)).toEqual(once);
      }),
      { numRuns: 3000 },
    );
  });
});
