// Per-glyph instance data for the GPU glyph renderer. Static data (quad, atlas rectangle, page,
// kind, pivot) is built once per layout; dynamic data (a 2 × 2 matrix, a translation, opacity and
// colour per glyph) is what animation writes every frame:
//
//   drawn corner = pivot + M · (corner − pivot) + t
//
// Pure: no GPU here, so the core and tests can fill the dynamic data.

import { bitmapOrigin, type AtlasEntry, type GlyphAtlas } from "./atlas";
import type { LoadedFont } from "./font";
import type { LayoutGlyph, TextLayout } from "./layout";

/** Floats per glyph in `statics`: quad x0 y0 x1 y1 | uv u0 v0 u1 v1 | page kind pivotX pivotY. */
export const STATIC_FLOATS = 12;
/** Floats per glyph in `dynamics`: m00 m01 m10 m11 | tx ty opacity 0 | r g b a (straight). */
export const DYNAMIC_FLOATS = 12;

export const KIND_BITMAP = 0;
export const KIND_SDF = 1;
export const KIND_COLOUR = 2;

export class GlyphInstances {
  count = 0;
  /** The layout glyph each instance draws. */
  glyphIndex: Int32Array;
  statics: Float32Array;
  dynamics: Float32Array;
  /** Pages used and their generation when built: a cleared page means a rebuild. */
  private readonly used = new Map<string, number>();
  /** Glyphs that could not be placed in the atlas. */
  dropped = 0;
  /** Bumped when statics change (the renderer re-uploads them). */
  version = 0;

  constructor(
    readonly layout: TextLayout,
    readonly atlas: GlyphAtlas,
    private readonly colour: readonly [number, number, number, number] = [1, 1, 1, 1],
  ) {
    const n = layout.glyphs.length;
    this.glyphIndex = new Int32Array(n);
    this.statics = new Float32Array(n * STATIC_FLOATS);
    this.dynamics = new Float32Array(n * DYNAMIC_FLOATS);
    this.build();
    this.reset();
  }

  /** Whether every page the instances use still holds their glyphs. */
  valid(): boolean {
    for (const [key, generation] of this.used) {
      const [kind, index] = key.split(":");
      const list = kind === "c" ? this.atlas.colourPages : this.atlas.pages;
      if (list[Number(index)]?.generation !== generation) return false;
    }
    return true;
  }

  /** Marks every used page as drawn this frame (so it is not evicted while on screen). */
  touch(): void {
    for (const key of this.used.keys()) {
      const [kind, index] = key.split(":");
      const page = (kind === "c" ? this.atlas.colourPages : this.atlas.pages)[Number(index)];
      if (page) this.atlas.touch(page);
    }
  }

  /**
   * Places every glyph in the atlas and writes the static data. When the atlas is full of
   * glyphs this frame already uses (fragmented over every page), it is cleared and the glyphs
   * placed again, once.
   */
  build(): void {
    const full = this.atlas.stats.full;
    this.place();
    if (this.atlas.stats.full > full) {
      this.atlas.reset();
      this.place();
    }
  }

  private place(): void {
    const { layout, atlas } = this;
    const s = this.statics;
    this.used.clear();
    this.dropped = 0;
    let n = 0;
    for (let i = 0; i < layout.glyphs.length; i++) {
      const g = layout.glyphs[i] as LayoutGlyph;
      const font = layout.fonts[g.font] as LoadedFont;
      let entry: AtlasEntry | null;
      let kind: number;
      if (g.colour) {
        entry = atlas.colour(font, g.glyph, layout.text.slice(g.start, g.end), g.size);
        kind = KIND_COLOUR;
        // Only the cluster's first glyph draws the cluster's picture.
        if (i > 0) {
          const p = layout.glyphs[i - 1] as LayoutGlyph;
          if (p.colour && p.start === g.start && p.font === g.font) entry = null;
        }
      } else {
        entry = atlas.outline(font, g.glyph, g.size, g.x);
        kind = atlas.mode === "sdf" ? KIND_SDF : KIND_BITMAP;
      }
      if (!entry) {
        if (font.box(g.glyph)) this.dropped++;
        continue;
      }
      const page = atlas.page(entry);
      this.used.set(`${entry.colour ? "c" : "m"}:${entry.page}`, page.generation);
      let x0: number;
      let y0: number;
      let k: number;
      if (kind === KIND_BITMAP) {
        x0 = bitmapOrigin(g.x, atlas.subpixel) + entry.left;
        y0 = Math.round(g.y) - entry.top;
        k = 1;
      } else {
        k = g.size / entry.rasterSize;
        x0 = g.x + entry.left * k;
        y0 = g.y - entry.top * k;
      }
      const o = n * STATIC_FLOATS;
      const size = page.size;
      s[o] = x0;
      s[o + 1] = y0;
      s[o + 2] = x0 + entry.width * k;
      s[o + 3] = y0 + entry.height * k;
      s[o + 4] = entry.x / size;
      s[o + 5] = entry.y / size;
      s[o + 6] = (entry.x + entry.width) / size;
      s[o + 7] = (entry.y + entry.height) / size;
      s[o + 8] = entry.page;
      s[o + 9] = kind;
      s[o + 10] = g.x + g.advance / 2;
      s[o + 11] = g.y - g.size * 0.3;
      this.glyphIndex[n] = i;
      n++;
    }
    this.count = n;
    this.version++;
  }

  /** Identity transforms, full opacity, the base colour. */
  reset(): void {
    const d = this.dynamics;
    const [r, g, b, a] = this.colour;
    for (let i = 0; i < this.count; i++) {
      const o = i * DYNAMIC_FLOATS;
      d[o] = 1;
      d[o + 1] = 0;
      d[o + 2] = 0;
      d[o + 3] = 1;
      d[o + 4] = 0;
      d[o + 5] = 0;
      d[o + 6] = 1;
      d[o + 7] = 0;
      d[o + 8] = r;
      d[o + 9] = g;
      d[o + 10] = b;
      d[o + 11] = a;
    }
  }

  /** Sets instance i's transform from translation, rotation (radians) and scale about its pivot. */
  setTransform(
    i: number,
    tx: number,
    ty: number,
    rotation: number,
    scaleX: number,
    scaleY = scaleX,
  ): void {
    const o = i * DYNAMIC_FLOATS;
    const c = Math.cos(rotation);
    const sn = Math.sin(rotation);
    const d = this.dynamics;
    d[o] = c * scaleX;
    d[o + 1] = -sn * scaleY;
    d[o + 2] = sn * scaleX;
    d[o + 3] = c * scaleY;
    d[o + 4] = tx;
    d[o + 5] = ty;
  }

  setOpacity(i: number, opacity: number): void {
    this.dynamics[i * DYNAMIC_FLOATS + 6] = opacity;
  }

  setColour(i: number, r: number, g: number, b: number, a = 1): void {
    const o = i * DYNAMIC_FLOATS + 8;
    this.dynamics[o] = r;
    this.dynamics[o + 1] = g;
    this.dynamics[o + 2] = b;
    this.dynamics[o + 3] = a;
  }
}
