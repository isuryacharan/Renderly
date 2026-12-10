// The app's own filter pack (packs/builtin/filters, R.5): the committed files are what
// make-filter-luts.mjs makes, the pack validates, and each look keeps the properties a usable
// grade needs.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { loadPackFromFiles } from "../packages/packs/src/load";
import {
  applyLook,
  LOOKS,
  luma,
  packFiles,
  toDisplay,
  toLinear,
  toneCurve,
} from "./filter-luts.mjs";

const ROOT = join(import.meta.dirname, "..", "packs/builtin/filters");

function files(dir, out = {}) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) files(path, out);
    else out[relative(ROOT, path).replace(/\\/g, "/")] = readFileSync(path, "utf8");
  }
  return out;
}

const grey = (v) => [v, v, v];

describe("builtin.filters", () => {
  it("is committed exactly as make-filter-luts.mjs writes it", () => {
    expect(files(ROOT)).toEqual(packFiles());
  });

  it("validates with no errors or warnings, eight filters with categories", async () => {
    const result = await loadPackFromFiles(files(ROOT), { allowBuiltin: true });
    expect(result.issues.map((i) => `${i.file} ${i.path} ${i.message}`)).toEqual([]);
    if (!result.ok) throw new Error("not valid");
    expect(result.pack.items.map((i) => i.type)).toEqual(Array(8).fill("filter"));
    for (const item of result.pack.items)
      if (item.type === "filter") expect(item.def.category, item.def.id).toBeTruthy();
  });

  it("is refused outside the app (the namespace is reserved)", async () => {
    expect((await loadPackFromFiles(files(ROOT))).ok).toBe(false);
  });
});

describe("colour math", () => {
  it("the sRGB transfer functions are inverses", () => {
    for (let i = 0; i <= 100; i++) expect(toDisplay(toLinear(i / 100))).toBeCloseTo(i / 100, 9);
  });

  it("the tone curve is strictly increasing and meets its ends", () => {
    for (const contrast of [0, 0.3, 0.8]) {
      const c = { contrast, black: 0.05, white: 0.95 };
      expect(toneCurve(0, c)).toBeCloseTo(0.05, 9);
      expect(toneCurve(1, c)).toBeCloseTo(0.95, 9);
      for (let i = 1; i <= 200; i++)
        expect(toneCurve(i / 200, c)).toBeGreaterThan(toneCurve((i - 1) / 200, c));
    }
  });

  it("an empty look changes nothing", () => {
    for (const c of [
      [0, 0, 0],
      [1, 1, 1],
      [0.2, 0.5, 0.9],
      [0.8, 0.1, 0.3],
    ])
      applyLook({}, c).forEach((v, i) => expect(v).toBeCloseTo(c[i], 6));
  });
});

describe("each look", () => {
  for (const { id, look } of LOOKS) {
    it(`${id}: the grey ramp stays in order and blacks stay dark`, () => {
      let previous = -1;
      for (let i = 0; i <= 64; i++) {
        const y = luma(applyLook(look, grey(i / 64)));
        expect(y).toBeGreaterThan(previous);
        previous = y;
      }
      expect(luma(applyLook(look, grey(0)))).toBeLessThan(0.12);
      // Moonlight is darker on purpose (day for night); the others keep white near white.
      expect(luma(applyLook(look, grey(1)))).toBeGreaterThan(id === "moonlight" ? 0.5 : 0.75);
    });

    it(`${id}: changes the picture`, () => {
      let most = 0;
      for (const c of [
        [0.7, 0.45, 0.3],
        [0.15, 0.2, 0.25],
        [0.85, 0.8, 0.7],
      ])
        most = Math.max(most, ...applyLook(look, c).map((v, i) => Math.abs(v - c[i])));
      expect(most).toBeGreaterThan(0.03);
    });
  }

  it("black and white has no colour", () => {
    const mono = LOOKS.find((l) => l.id === "black-and-white").look;
    for (const c of [
      [0.9, 0.2, 0.1],
      [0.1, 0.6, 0.9],
      [0.4, 0.4, 0.2],
    ]) {
      const [r, g, b] = applyLook(mono, c);
      expect(Math.abs(r - g) + Math.abs(g - b)).toBeLessThan(1e-9);
    }
    // A red filter's response: red lighter than blue of the same display brightness.
    expect(applyLook(mono, [0.8, 0.2, 0.2])[0]).toBeGreaterThan(
      applyLook(mono, [0.2, 0.2, 0.8])[0],
    );
  });

  it("golden hour is warm, overcast and moonlight are cool", () => {
    const mid = grey(0.5);
    const of = (id) => applyLook(LOOKS.find((l) => l.id === id).look, mid);
    expect(of("golden-hour")[0]).toBeGreaterThan(of("golden-hour")[2]);
    expect(of("overcast")[2]).toBeGreaterThan(of("overcast")[0]);
    expect(of("moonlight")[2]).toBeGreaterThan(of("moonlight")[0]);
    expect(luma(of("moonlight"))).toBeLessThan(0.4);
  });
});
