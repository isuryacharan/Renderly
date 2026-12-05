// Loaded fonts: a HarfBuzz face and font per key, with the cmap coverage, metrics and glyph
// outlines the layout and the rasterisers need. HarfBuzz runs at the font's own units (scale =
// units per em), so shaping results do not depend on the size and can be cached across sizes.

import { fontKeyId, type FallbackChain, type FontKey, type FontProvider } from "./fonts";
import { hasEmoji, scriptsIn } from "./unicode/script";

export type HarfBuzz = typeof import("harfbuzzjs");

let harfBuzz: Promise<HarfBuzz> | null = null;
/** Loads HarfBuzz (WASM, about 440 kB) once. */
export function loadHarfBuzz(): Promise<HarfBuzz> {
  return (harfBuzz ??= import("harfbuzzjs"));
}

/** One outline command in font units, y up: M x y, L x y, Q cx cy x y, C c1x c1y c2x c2y x y, Z. */
export interface PathCommand {
  type: "M" | "L" | "Q" | "C" | "Z";
  values: number[];
}

export interface GlyphBox {
  /** Ink box in font units, y up: left, bottom, right, top. Empty glyphs have none. */
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

type HbFace = InstanceType<HarfBuzz["Face"]>;
type HbFont = InstanceType<HarfBuzz["Font"]>;

export class LoadedFont {
  readonly id: string;
  readonly upem: number;
  readonly ascender: number;
  readonly descender: number;
  readonly lineGap: number;
  /** The font draws in colour (COLR/CPAL, sbix or CBDT): its glyphs go to the colour atlas. */
  readonly colour: boolean;
  private readonly coverage: Set<number>;
  private readonly outlines = new Map<number, PathCommand[]>();
  private readonly boxes = new Map<number, GlyphBox | null>();

  constructor(
    readonly key: FontKey,
    readonly hb: HarfBuzz,
    readonly face: HbFace,
    readonly font: HbFont,
    /** The sfnt bytes, kept for rasterisers that need the whole font (colour glyphs). */
    readonly bytes: Uint8Array,
  ) {
    this.id = fontKeyId(key);
    this.upem = face.upem;
    const axes = face.getAxisInfos();
    const variations: InstanceType<HarfBuzz["Variation"]>[] = [];
    if (axes.wght) variations.push(new hb.Variation("wght", clamp(key.weight, axes.wght)));
    if (key.italic && axes.ital) variations.push(new hb.Variation("ital", 1));
    for (const [tag, value] of Object.entries(key.axes ?? {}))
      if (axes[tag] && tag !== "wght")
        variations.push(new hb.Variation(tag, clamp(value, axes[tag])));
    if (variations.length) font.setVariations(variations);
    const extents = font.hExtents();
    this.ascender = extents.ascender;
    this.descender = -extents.descender;
    this.lineGap = extents.lineGap;
    this.colour = face.hasColorPaint() || face.hasColorLayers() || face.hasColorPng();
    this.coverage = new Set(face.collectUnicodes());
  }

  /** Whether the cmap maps this code point. */
  has(codePoint: number): boolean {
    return this.coverage.has(codePoint);
  }

  /** The glyph's outline in font units (cached). */
  outline(glyph: number): PathCommand[] {
    let path = this.outlines.get(glyph);
    if (!path) {
      path = this.font.glyphToJson(glyph) as PathCommand[];
      this.outlines.set(glyph, path);
    }
    return path;
  }

  /** The glyph's ink box in font units, or null for a glyph that draws nothing. */
  box(glyph: number): GlyphBox | null {
    let box = this.boxes.get(glyph);
    if (box === undefined) {
      const e = this.font.glyphExtents(glyph);
      box =
        e && e.width !== 0 && e.height !== 0
          ? {
              x0: e.xBearing,
              x1: e.xBearing + e.width,
              y1: e.yBearing,
              y0: e.yBearing + e.height,
            }
          : null;
      this.boxes.set(glyph, box);
    }
    return box;
  }
}

const clamp = (v: number, axis: { min: number; max: number }) =>
  Math.min(axis.max, Math.max(axis.min, v));

/** Loads fonts through a provider and keeps them; layout reads loaded fonts synchronously. */
export class FontLibrary {
  private readonly loaded = new Map<string, LoadedFont | null>();
  private readonly loading = new Map<string, Promise<LoadedFont | null>>();

  private constructor(
    readonly hb: HarfBuzz,
    private readonly provider: FontProvider,
  ) {}

  static async create(provider: FontProvider): Promise<FontLibrary> {
    return new FontLibrary(await loadHarfBuzz(), provider);
  }

  /** Loads a font (once); null when the provider has none or the bytes are not a font. */
  load(key: FontKey): Promise<LoadedFont | null> {
    const id = fontKeyId(key);
    let pending = this.loading.get(id);
    if (!pending) {
      pending = this.provider.load(key).then((bytes) => {
        let font: LoadedFont | null = null;
        if (bytes) {
          try {
            const face = new this.hb.Face(new this.hb.Blob(bytes));
            if (face.upem > 0)
              font = new LoadedFont(key, this.hb, face, new this.hb.Font(face), bytes);
          } catch {
            font = null;
          }
        }
        this.loaded.set(id, font);
        return font;
      });
      this.loading.set(id, pending);
    }
    return pending;
  }

  /** A font already loaded, or undefined (null if loading found none). */
  get(key: FontKey): LoadedFont | null | undefined {
    return this.loaded.get(fontKeyId(key));
  }

  /**
   * Loads every font a layout of `text` could use: the requested fonts and the fallbacks for
   * the scripts present (and emoji fonts when the text has emoji).
   */
  async prepare(text: string, fonts: readonly FontKey[], chain: FallbackChain): Promise<void> {
    const keys: FontKey[] = [...fonts, ...chain.common];
    for (const script of scriptsIn(text)) keys.push(...(chain.byScript[script] ?? []));
    if (hasEmoji(text)) keys.push(...chain.emoji);
    const siblings = keys.flatMap((key) => chain.siblings?.(key) ?? []);
    await Promise.all([...keys, ...siblings].map((key) => this.load(key)));
  }
}
