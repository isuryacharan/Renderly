import { describe, expect, test } from "vitest";
import { bitmapOrigin, GlyphAtlas, subpixelShift, type MemoryAccount } from "./atlas";
import type { LoadedFont, PathCommand } from "./font";

/** A stand-in font whose glyphs (but 0, which is empty) are 600 × 700 units, 1000 units per em. */
function fakeFont(id = "fake"): LoadedFont {
  const box = () => ({ x0: 0, y0: 0, x1: 600, y1: 700 });
  return {
    id,
    upem: 1000,
    colour: false,
    box: (g: number) => (g === 0 ? null : box()),
    outline: (): PathCommand[] => {
      const b = box();
      return [
        { type: "M", values: [b.x0, b.y0] },
        { type: "L", values: [b.x1, b.y0] },
        { type: "L", values: [b.x1, b.y1] },
        { type: "L", values: [b.x0, b.y1] },
        { type: "Z", values: [] },
      ];
    },
  } as unknown as LoadedFont;
}

class Budget implements MemoryAccount {
  used = 0;
  private readonly items = new Map<string, number>();
  constructor(readonly ceiling: number) {}
  reserve(key: string, bytes: number) {
    const next = this.used - (this.items.get(key) ?? 0) + bytes;
    if (next > this.ceiling) return false;
    this.items.set(key, bytes);
    this.used = next;
    return true;
  }
  release(key: string) {
    this.used -= this.items.get(key) ?? 0;
    this.items.delete(key);
  }
}

describe("glyph atlas", () => {
  test("glyphs are rasterised once and packed without overlap", () => {
    const atlas = new GlyphAtlas({ mode: "bitmap", pageSize: 128 });
    const font = fakeFont();
    const entries = [1, 2, 3, 4, 5, 6].map((g) => atlas.outline(font, g, 40)!);
    expect(atlas.outline(font, 3, 40)).toBe(entries[2]);
    expect(atlas.stats.rasterised).toBe(6);
    for (const a of entries)
      for (const b of entries)
        if (a !== b)
          expect(
            a.x + a.width <= b.x ||
              b.x + b.width <= a.x ||
              a.y + a.height <= b.y ||
              b.y + b.height <= a.y,
          ).toBe(true);
    expect(atlas.outline(font, 0, 40)).toBeNull(); // empty glyph
  });

  test("bitmaps are kept per size and subpixel position; distance fields per glyph", () => {
    const font = fakeFont();
    const bitmap = new GlyphAtlas({ mode: "bitmap" });
    expect(bitmap.outline(font, 5, 20, 0.0)).not.toBe(bitmap.outline(font, 5, 20, 0.5));
    expect(bitmap.outline(font, 5, 20, 3.0)).toBe(bitmap.outline(font, 5, 20, 7.0));
    expect(bitmap.outline(font, 5, 20)).not.toBe(bitmap.outline(font, 5, 30));
    const sdf = new GlyphAtlas({ mode: "sdf" });
    expect(sdf.outline(font, 5, 20, 0.3)).toBe(sdf.outline(font, 5, 300, 0.7));
  });

  test("subpixel positions round to the nearest step; a whole pixel moves the origin", () => {
    expect(subpixelShift(10.1, 4)).toBe(0);
    expect(subpixelShift(10.2, 4)).toBe(0.25);
    expect(subpixelShift(10.9, 4)).toBe(0);
    expect(bitmapOrigin(10.9, 4)).toBe(11);
    expect(bitmapOrigin(10.6, 4)).toBe(10);
  });

  test("pages are accounted, and the least recently used page not drawn this frame is evicted", () => {
    const budget = new Budget(2 * 64 * 64);
    const atlas = new GlyphAtlas({ mode: "bitmap", pageSize: 64, memory: budget, name: "t" });
    const font = fakeFont();
    // At 40 px a glyph takes 28 × 32 texels with padding: four per 64² page. Fill two pages over
    // two frames.
    const frame1: number[] = [];
    for (let g = 40; g < 44; g++) frame1.push(atlas.outline(font, g, 40)!.page);
    atlas.beginFrame();
    const frame2: number[] = [];
    for (let g = 44; g < 48; g++) frame2.push(atlas.outline(font, g, 40)!.page);
    expect(atlas.pages.length).toBe(2);
    expect(budget.used).toBe(2 * 64 * 64);
    expect(atlas.stats.evictions).toBe(0);
    // Frame 3 touches frame 2's glyphs, then needs room: frame 1's page goes.
    atlas.beginFrame();
    for (let g = 44; g < 48; g++) atlas.outline(font, g, 40);
    const before = atlas.pages.map((p) => p.generation);
    const entry = atlas.outline(font, 60, 40)!;
    expect(entry).not.toBeNull();
    expect(atlas.stats.evictions).toBe(1);
    const evicted = atlas.pages.findIndex((p, i) => p.generation !== before[i]);
    expect(frame1).toContain(evicted);
    expect(frame2).not.toContain(evicted);
    // Glyphs from the evicted page are rasterised again when asked for.
    const count = atlas.stats.rasterised;
    atlas.outline(font, 40, 40);
    expect(atlas.stats.rasterised).toBe(count + 1);
    expect(budget.used).toBe(2 * 64 * 64);
    atlas.dispose();
    expect(budget.used).toBe(0);
  });

  test("when every page holds glyphs of this frame, nothing is evicted and the glyph is refused", () => {
    const atlas = new GlyphAtlas({ mode: "bitmap", pageSize: 64, maxPages: 1 });
    const font = fakeFont();
    let refused = 0;
    for (let g = 40; g < 60; g++) if (!atlas.outline(font, g, 40)) refused++;
    expect(refused).toBeGreaterThan(0);
    expect(atlas.stats.full).toBe(refused);
    expect(atlas.stats.evictions).toBe(0);
    atlas.reset();
    expect(atlas.outline(font, 59, 40)).not.toBeNull();
    expect(atlas.pages[0]!.generation).toBe(1);
  });

  test("a glyph larger than a page is refused", () => {
    const atlas = new GlyphAtlas({ mode: "bitmap", pageSize: 64 });
    expect(atlas.outline(fakeFont(), 50, 400)).toBeNull();
    expect(atlas.stats.refused).toBe(1);
  });
});
