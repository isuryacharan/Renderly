// The performance HUD's text figures (S4.3): glyphs counted once per glyph, whatever its layers,
// and the time per layer and per frame that drew text.

import { describe, expect, it } from "vitest";
import { sceneGlyphs, textStats } from "./text-runtime";
import type { TextPass, TextQuad } from "./text-scene";

const quad = (shape: 0 | 1 | 2) => ({ shape }) as TextQuad;
const pass = (kind: TextPass["kind"], quads: TextQuad[]): TextPass => ({
  kind,
  quads,
  size: { width: 1, height: 1 },
  sigma: 0,
});

describe("text stats", () => {
  it("counts each glyph once: fill and colour glyphs, not boxes, strokes, shadows or glows", () => {
    const glyphs = [quad(0), quad(0), quad(0)];
    expect(
      sceneGlyphs({
        passes: [
          pass("box", [quad(1)]),
          pass("shadow", glyphs),
          pass("glow", glyphs),
          pass("stroke", glyphs),
          pass("stroke", glyphs),
          pass("fill", glyphs),
          pass("colour", [quad(2), quad(2)]),
        ],
      }),
    ).toBe(5);
    expect(sceneGlyphs({ passes: [] })).toBe(0);
  });

  it("gives time per layer and per frame", () => {
    expect(textStats({ times: [1, 2, 3, 6], glyphs: 400, frames: 2 })).toEqual({
      layers: 4,
      glyphs: 400,
      frames: 2,
      meanMs: 3,
      maxMs: 6,
      frameMs: 6,
    });
    expect(textStats({ times: [], glyphs: 0, frames: 0 })).toEqual({
      layers: 0,
      glyphs: 0,
      frames: 0,
      meanMs: 0,
      maxMs: 0,
      frameMs: 0,
    });
  });
});
