// Shaping with HarfBuzz. A range of a paragraph is shaped with a little of the text around it
// as context (so Arabic joins across a style or font change), at the font's own units, and the
// result is cached: a re-layout at another width or size shapes nothing again.

import type { GlyphInfo, GlyphPosition } from "harfbuzzjs";
import type { HarfBuzz, LoadedFont } from "./font";

/** Shaped glyphs in HarfBuzz output order (visual order for right-to-left runs). Font units. */
export interface ShapedGlyphs {
  count: number;
  glyph: Uint32Array;
  /** UTF-16 offset into the paragraph of the cluster each glyph belongs to. */
  cluster: Uint32Array;
  /** HarfBuzz glyph flags (bit 0: unsafe to break before this glyph's cluster). */
  flags: Uint8Array;
  advance: Float32Array;
  offsetX: Float32Array;
  offsetY: Float32Array;
}

export const UNSAFE_TO_BREAK = 1;
const CONTEXT = 16;
const CACHE_SIZE = 2048;

export interface ShapeRequest {
  font: LoadedFont;
  /** The paragraph text. */
  text: string;
  start: number;
  end: number;
  rtl: boolean;
  /** ISO 15924, e.g. "Latn"; "Zyyy" lets HarfBuzz treat it as common. */
  script: string;
  language?: string | undefined;
  /** OpenType features, e.g. { liga: 0, kern: 1 }. */
  features?: Readonly<Record<string, number>> | undefined;
}

export class Shaper {
  private readonly buffer: InstanceType<HarfBuzz["Buffer"]>;
  private readonly cache = new Map<string, ShapedGlyphs>();
  /** Shaping calls that missed the cache (for tests and benchmarks). */
  misses = 0;

  constructor(private readonly hb: HarfBuzz) {
    this.buffer = new hb.Buffer();
  }

  shape(r: ShapeRequest): ShapedGlyphs {
    let ws = Math.max(0, r.start - CONTEXT);
    if (ws > 0 && isLowSurrogate(r.text.charCodeAt(ws))) ws--;
    let we = Math.min(r.text.length, r.end + CONTEXT);
    if (we < r.text.length && isLowSurrogate(r.text.charCodeAt(we))) we++;
    const window = r.text.slice(ws, we);
    const features = r.features
      ? Object.keys(r.features)
          .sort()
          .map((k) => `${k}=${(r.features as Readonly<Record<string, number>>)[k]}`)
          .join(",")
      : "";
    const key = `${r.font.id}\u0001${r.script}${r.rtl ? "R" : "L"}${r.language ?? ""}\u0001${features}\u0001${r.start - ws}:${r.end - r.start}\u0001${window}`;
    const hit = this.cache.get(key);
    if (hit) {
      this.cache.delete(key);
      this.cache.set(key, hit);
      return withOffset(hit, ws);
    }
    this.misses++;
    const hb = this.hb;
    const b = this.buffer;
    b.reset();
    b.addText(window, r.start - ws, r.end - r.start);
    b.setDirection(r.rtl ? hb.Direction.RTL : hb.Direction.LTR);
    b.setScript(r.script === "Zinh" ? "Zyyy" : r.script);
    if (r.language) b.setLanguage(r.language);
    hb.shape(
      r.font.font,
      b,
      r.features ? Object.entries(r.features).map(([tag, v]) => new hb.Feature(tag, v)) : undefined,
    );
    const infos = b.getGlyphInfos();
    const positions = b.getGlyphPositions();
    const n = infos.length;
    const out: ShapedGlyphs = {
      count: n,
      glyph: new Uint32Array(n),
      cluster: new Uint32Array(n),
      flags: new Uint8Array(n),
      advance: new Float32Array(n),
      offsetX: new Float32Array(n),
      offsetY: new Float32Array(n),
    };
    for (let i = 0; i < n; i++) {
      const info = infos[i] as GlyphInfo;
      const pos = positions[i] as GlyphPosition;
      out.glyph[i] = info.codepoint;
      out.cluster[i] = info.cluster; // relative to the window
      out.flags[i] = info.flags;
      out.advance[i] = pos.xAdvance;
      out.offsetX[i] = pos.xOffset;
      out.offsetY[i] = pos.yOffset;
    }
    this.cache.set(key, out);
    if (this.cache.size > CACHE_SIZE) this.cache.delete(this.cache.keys().next().value as string);
    return withOffset(out, ws);
  }
}

const isLowSurrogate = (c: number) => c >= 0xdc00 && c <= 0xdfff;

/** The cached glyphs with clusters moved from the window to the paragraph. */
function withOffset(g: ShapedGlyphs, offset: number): ShapedGlyphs {
  if (offset === 0) return g;
  const cluster = new Uint32Array(g.count);
  for (let i = 0; i < g.count; i++) cluster[i] = (g.cluster[i] as number) + offset;
  return { ...g, cluster };
}
