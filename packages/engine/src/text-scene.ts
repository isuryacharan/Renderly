// Text clips (S4.3, S4.5): from a text clip at a time to the shapes that draw it. Pure: no GPU.
// The GPU (text-runtime.ts) and the CPU reference (reference.ts) both draw the same `TextScene`,
// so they check each other's drawing (coverage, colour, blending, blur), not the layout.
//
// 1. `textInput`: the clip's `FrameText` (core) becomes the text engine's input: one style run
//    per span (case applied, sizes in output pixels: a style unit is 1/1080 of the frame's
//    shorter side), the alignment, the box and the line height.
// 2. The text engine lays it out (HarfBuzz, bidi, line breaks: @renderly/text).
// 3. `layoutUnits` gives core's animators the glyphs as units (graphemes, words, lines in reading
//    order), and `textGlyphStates` (core) a matrix, opacity, colour mixes, box and blur per glyph.
// 4. `textScene` turns the layout and the states into passes, drawn bottom first: boxes, shadows,
//    glows, outside strokes in their order, the fill, then centre and inside strokes in their
//    order (an inside stroke drawn under the fill would be hidden by it). Each pass is the union
//    of its shapes (MAX blending of premultiplied colour, so a stroke overlapping its neighbour's
//    is not darker where they overlap), then laid over the picture so far ("over"). Shadows and
//    glows are the text's silhouette, blurred (Gaussian; drawn smaller first when wide).
//
// Glyphs are drawn from signed distance fields (`GlyphAtlas` in sdf mode), so one field serves
// every size, turn and stroke: a glyph's distance in output pixels is (s - 0.5) * `scale` where s
// is the field's value, and a shape's coverage is a one-pixel ramp around a distance threshold:
// the fill at 0, an outside stroke of width w at -w, a centre stroke between -w/2 and w/2, an
// inside stroke between 0 and w. Distance-field strokes have round joins whatever `join` says
// (docs/decisions/0017-text-rendering.md). A field reaches only `spread` raster pixels from the
// outline, so the atlas for a glyph is chosen by how far its strokes reach.
//
// The picture is the text placed in the frame: the clip's transform (position, scale, rotation,
// anchor, mirroring) is part of each shape's matrix, so text stays sharp at any scale. The text
// block's centre is the layer's centre. Crop does not apply to text.

import {
  captionPlacement,
  frameTextAt,
  type CaptionStyleResolver,
  textGlyphStates,
  type AnimatorValue,
  type FrameText,
  type GlyphState,
  type GraphText,
  type Matrix,
  type TextSpan,
  type TextUnits,
} from "@renderly/core";
import {
  GlyphAtlas,
  type AtlasEntry,
  type ColourRasteriser,
  type LoadedFont,
  type MemoryAccount,
  type StyleRun,
  type TextInput,
  type TextLayout,
  type TextStyle,
} from "@renderly/text";
import type { Size } from "./layout";
import type { Transform } from "./timeline";

/** Entries per gradient ramp. */
export const RAMP_SIZE = 256;
/** The widest Gaussian the blur passes run: sigma in pixels of the (possibly shrunk) target. */
export const MAX_SIGMA = 12;

/** One shape of a pass: a glyph's distance field, or a rounded box. */
export interface TextQuad {
  /** 0: a glyph's distance field; 1: a rounded box; 2: a colour glyph's picture (emoji). */
  shape: 0 | 1 | 2;
  /** Glyphs: the atlas (index into `TextScene.atlases`) and its page. */
  atlas: number;
  page: number;
  /** The quad in layout pixels, before `matrix`: x0, y0, x1, y1. */
  rect: [number, number, number, number];
  /**
   * Glyphs: the field's texels in its page (x0, y0, x1, y1), mapped linearly onto `rect`.
   * Boxes: the box in layout pixels.
   */
  uv: [number, number, number, number];
  /** Layout pixels → target pixels (y down). */
  matrix: Matrix;
  /** Target pixels per unit of distance: of field value (glyphs) or of layout pixels (boxes). */
  scale: number;
  /** Boxes: the corner radius in layout pixels. */
  radius: number;
  /** Coverage is ramp(d + outer) - ramp(d - inner) (no second term when inner < 0), in pixels. */
  outer: number;
  inner: number;
  /** The ramp's width in pixels (1: plain anti-aliasing; wider: the glyph's blur). */
  soft: number;
  /** Premultiplied colour (when there is no gradient). */
  color: [number, number, number, number];
  /** Gradient: [a, b, c, kind]; kind 0 none, 1 linear (t = a x + b y + c), 2 radial (t = |p - (a, b)| c). */
  gradient: [number, number, number, number];
  /** The gradient's ramp (row of `TextScene.ramps`). */
  row: number;
  /** Straight colour to mix toward, and how far (an animator's colour). */
  mix: [number, number, number, number];
  opacity: number;
}

export interface TextPass {
  kind: "box" | "shadow" | "glow" | "stroke" | "fill" | "colour";
  quads: TextQuad[];
  /** The size the pass is drawn at: the output, or smaller for a wide blur. */
  size: Size;
  /** Gaussian sigma in pixels of `size` (0: no blur). */
  sigma: number;
}

export interface TextScene {
  passes: TextPass[];
  /** Gradient ramps: `rows` rows of RAMP_SIZE premultiplied RGBA. */
  ramps: Float32Array;
  rows: number;
  /** The atlases the quads name. */
  atlases: GlyphAtlas[];
}

// ---------------------------------------------------------------------------------------------
// Colours

/** "#rrggbb" or "#rrggbbaa" → straight [r, g, b, a], 0..1. */
export function parseColour(hex: string): [number, number, number, number] {
  const n = (i: number) => parseInt(hex.slice(i, i + 2), 16) / 255;
  return [n(1), n(3), n(5), hex.length >= 9 ? n(7) : 1];
}

const premultiply = ([r, g, b, a]: readonly number[]): [number, number, number, number] => [
  (r ?? 0) * (a ?? 0),
  (g ?? 0) * (a ?? 0),
  (b ?? 0) * (a ?? 0),
  a ?? 0,
];

/** A gradient's ramp: RAMP_SIZE premultiplied colours, interpolated premultiplied (as CSS does). */
export function gradientRamp(stops: readonly { at: number; color: string }[]): Float32Array {
  const sorted = [...stops]
    .sort((a, b) => a.at - b.at)
    .map((s) => ({
      at: s.at,
      c: premultiply(parseColour(s.color)),
    }));
  const out = new Float32Array(RAMP_SIZE * 4);
  for (let i = 0; i < RAMP_SIZE; i++) {
    const t = i / (RAMP_SIZE - 1);
    let c = (sorted[0] as (typeof sorted)[number]).c;
    for (let k = 0; k < sorted.length; k++) {
      const s = sorted[k] as (typeof sorted)[number];
      const next = sorted[k + 1];
      if (t <= s.at) {
        c = s.c;
        break;
      }
      if (!next) {
        c = s.c;
        break;
      }
      if (t < next.at) {
        const f = (t - s.at) / (next.at - s.at);
        c = [0, 1, 2, 3].map((j) => (s.c[j] as number) * (1 - f) + (next.c[j] as number) * f) as [
          number,
          number,
          number,
          number,
        ];
        break;
      }
    }
    out.set(c, i * 4);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Layout input

/**
 * A text case applied character by character without changing the text's length, so offsets in
 * the layout are offsets in the content (the on-canvas editor's carets rely on it): a character
 * whose other case is longer (ß) keeps its own form. Title case capitalises a character at the
 * start of the content or after white space. Locale-independent, so every machine agrees.
 */
export function applyCase(
  text: string,
  mode: TextSpan["style"]["case"],
  wordStart: boolean,
): string {
  if (mode === "none") return text;
  let out = "";
  let start = wordStart;
  for (const ch of text) {
    const upper = mode === "upper" || (mode === "title" && start);
    const next = upper ? ch.toUpperCase() : mode === "lower" ? ch.toLowerCase() : ch;
    out += next.length === ch.length ? next : ch;
    start = /\s/.test(ch);
  }
  return out;
}

/** A span's style for the text engine, at `unit` layout pixels per style unit. */
function layoutStyle(style: TextSpan["style"], unit: number): TextStyle {
  const size = style.size * unit;
  return {
    font: {
      family: style.font.family,
      weight: style.font.weight,
      italic: style.font.italic,
      ...(style.font.axes ? { axes: style.font.axes } : {}),
    },
    size,
    letterSpacing: style.letterSpacing * size,
  };
}

/**
 * The text engine's input for a text at a time: the one helper the renderer and the on-canvas
 * editor can share. One style run per span (the run's index is the span's; offsets are the
 * content's, as `applyCase` keeps lengths); sizes at `scale` layout pixels per style unit (the
 * renderer lays out in output pixels, `frame.unit`; the editor may pass 1 for style units, the
 * layout scales with it); `justify` set from the start; the line height as the style says it, a
 * multiple of the largest font size on the line (`TextInput.lineHeight`). Null for an empty
 * text. `fallback` is set by the caller.
 */
export function textInput(frame: FrameText, scale = frame.unit): TextInput | null {
  if (frame.content.length === 0 || frame.spans.length === 0) return null;
  let text = "";
  const runs: StyleRun[] = [];
  for (const span of frame.spans) {
    const before = frame.content[span.start - 1];
    text += applyCase(
      frame.content.slice(span.start, span.end),
      span.style.case,
      before === undefined || /\s/.test(before),
    );
    runs.push({ start: span.start, end: span.end, style: layoutStyle(span.style, scale) });
  }
  text += frame.content.slice(text.length);
  return {
    text,
    style: (runs[0] as StyleRun).style,
    runs,
    // Justification is not built yet: justified text is set flush to its start.
    align: frame.align === "justify" ? "start" : frame.align,
    box:
      frame.boxMode === "fixed"
        ? { mode: "fixed", width: Math.max(1e-3, frame.width * scale) }
        : { mode: "auto" },
    lineHeight: frame.lineSpacing,
  };
}

/** A stable key for a layout input (its fallback chain left out: the caller keys that). */
export function inputKey(input: TextInput): string {
  return JSON.stringify([input.text, input.runs, input.align, input.box, input.lineHeight]);
}

/** The laid-out glyphs as core's animators see them (graphemes, words, lines; reading order). */
export function layoutUnits(layout: TextLayout): TextUnits {
  const words = layout.words;
  const wordAt = (start: number) => {
    // The last word starting at or before `start` (spaces belong to the word before them).
    let lo = 0;
    let hi = words.length - 1;
    let found = 0;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if ((words[mid] as number) <= start) {
        found = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    return found;
  };
  return {
    glyphs: layout.glyphs.map((g) => {
      const line = layout.lines[g.line];
      return {
        character: g.grapheme,
        word: g.word >= 0 ? g.word : wordAt(g.start),
        line: g.line,
        x: g.x,
        y: line?.top ?? 0,
        width: g.advance,
        height: line?.height ?? 0,
        size: g.size,
        offset: g.start,
      };
    }),
    characters: layout.graphemes.length,
    words: Math.max(1, words.length),
    lines: Math.max(1, layout.lines.length),
  };
}

/** Every glyph's animation state at the frame (no animations: identity states). */
export function glyphStates(
  layout: TextLayout,
  frame: FrameText,
  resolve?: (item: string, hash: string) => readonly AnimatorValue[] | undefined,
): GlyphState[] {
  return textGlyphStates(layoutUnits(layout), frame.animations, resolve, frame.caption);
}

/**
 * The transform a caption (S4.8) is drawn with: the clip's own, moved to where its caption style
 * places a block of the layout's size (lower centre by default) and shrunk to fit the style's
 * width. Other texts keep the clip's transform.
 */
export function placedTransform(
  frame: FrameText,
  layout: { width: number; height: number },
  transform: Transform,
  size: Size,
): Transform {
  if (!frame.caption) return transform;
  const place = captionPlacement(frame.caption.placement, layout, size, {
    x: transform.scaleX,
    y: transform.scaleY,
  });
  return {
    ...transform,
    x: transform.x + place.x,
    y: transform.y + place.y,
    scaleX: transform.scaleX * place.fit,
    scaleY: transform.scaleY * place.fit,
  };
}

// ---------------------------------------------------------------------------------------------
// Placement

const multiply = (m: Matrix, n: Matrix): Matrix => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];

/** Pixels per layout pixel of a matrix (the square root of its area scale). */
export const matrixScale = (m: Matrix) => Math.sqrt(Math.abs(m[0] * m[3] - m[1] * m[2]));

/**
 * Layout pixels → output pixels: the text block's centre at the layer's centre, then the clip's
 * transform as the compositor maps a layer (reference.ts `layerPosition`, run forwards).
 */
export function textView(
  layout: { width: number; height: number },
  t: Transform,
  size: Size,
): Matrix {
  const { width: W, height: H } = size;
  const fx = t.flipX ? -1 : 1;
  const fy = t.flipY ? -1 : 1;
  const a = (t.rotation * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  // m = (flip * (p - centre) - anchor px) * scale; output = R m + ((0.5 + x) W, (0.5 + y) H).
  const sx = fx * t.scaleX;
  const sy = fy * t.scaleY;
  const mx = -(layout.width / 2) * sx - t.anchorX * W * t.scaleX;
  const my = -(layout.height / 2) * sy - t.anchorY * H * t.scaleY;
  return [
    c * sx,
    s * sx,
    -s * sy,
    c * sy,
    c * mx - s * my + (0.5 + t.x) * W,
    s * mx + c * my + (0.5 + t.y) * H,
  ];
}

// ---------------------------------------------------------------------------------------------
// Field atlases

/** Field sizes (pixels per em) and spreads (field pixels) the atlases come in. */
const RASTER_SIZES = [32, 64, 128] as const;
const SPREADS = [4, 8, 16, 32] as const;

/**
 * The distance-field atlases text draws from, one per field size and spread, made when first
 * needed. A glyph drawn small takes a small field; a wide stroke takes a wide spread.
 */
export class FieldAtlases {
  readonly list: GlyphAtlas[] = [];
  private readonly byKey = new Map<string, number>();
  /** The colour atlas's index in `list` (made on the first colour glyph), or -1. */
  private colourIndex = -1;
  /**
   * Draws colour glyphs (emoji) into the colour atlas: set by `TextLayouts` from the rasteriser
   * that registered the fonts with the browser. None: colour glyphs are not drawn.
   */
  colourRasteriser: ColourRasteriser | null = null;

  constructor(
    private readonly memory: MemoryAccount | null = null,
    private readonly name = "text",
  ) {}

  /** Starts a frame: pages drawn from now on are kept until the next. */
  beginFrame(): void {
    for (const atlas of this.list) atlas.beginFrame();
  }

  /**
   * The picture of colour glyph `glyph` (the cluster `cluster` of `font`) for a glyph drawn at
   * `drawn` pixels per em: drawn by the browser at the next of the atlas's sizes (so it depends on
   * the drawn size only, never on history), premultiplied RGBA. Null when there is no rasteriser,
   * the glyph is empty or there is no room.
   */
  colour(
    font: LoadedFont,
    glyph: number,
    cluster: string,
    drawn: number,
  ): { atlas: number; entry: AtlasEntry } | null {
    if (!this.colourRasteriser) return null;
    if (this.colourIndex < 0) {
      this.colourIndex = this.list.length;
      this.list.push(
        new GlyphAtlas(
          {
            mode: "bitmap",
            pageSize: 1024,
            maxPages: 2,
            ...(this.memory ? { memory: this.memory } : {}),
            name: `${this.name} colour`,
          },
          (f, g, c, s) => this.colourRasteriser?.(f, g, c, s) ?? null,
        ),
      );
    }
    const atlas = this.list[this.colourIndex] as GlyphAtlas;
    const entry = atlas.colour(font, glyph, cluster, drawn);
    return entry ? { atlas: this.colourIndex, entry } : null;
  }

  /**
   * The field of `glyph` for a glyph drawn at `drawn` pixels per em whose shapes reach `reach`
   * pixels outside its outline: its atlas's index and entry, or null (empty glyph, no room).
   */
  field(
    font: LoadedFont,
    glyph: number,
    drawn: number,
    reach: number,
  ): { atlas: number; entry: AtlasEntry } | null {
    const raster: number = RASTER_SIZES.find((s) => s >= drawn) ?? 128;
    const k = Math.max(drawn, 1e-3) / raster;
    const spread: number = SPREADS.find((s) => s * k >= reach) ?? 32;
    const key = `${raster}/${spread}`;
    let index = this.byKey.get(key);
    if (index === undefined) {
      index = this.list.length;
      this.list.push(
        new GlyphAtlas({
          mode: "sdf",
          sdfSize: raster,
          sdfSpread: spread,
          pageSize: 1024,
          maxPages: 4,
          ...(this.memory ? { memory: this.memory } : {}),
          name: `${this.name} field ${key}`,
        }),
      );
      this.byKey.set(key, index);
    }
    const entry = (this.list[index] as GlyphAtlas).outline(font, glyph, raster);
    return entry ? { atlas: index, entry } : null;
  }

  /** Bytes of every page. */
  get bytes(): number {
    return this.list.reduce((n, a) => n + a.bytes, 0);
  }

  dispose(): void {
    for (const atlas of this.list) atlas.dispose();
    this.list.length = 0;
    this.byKey.clear();
    this.colourIndex = -1;
  }
}

// ---------------------------------------------------------------------------------------------
// The scene

type Style = TextSpan["style"];
type Rgba = [number, number, number, number];

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** How far a style's strokes reach outside the outline, in layout pixels. */
function strokeReach(style: Style, unit: number): number {
  let reach = 0;
  for (const s of style.strokes) {
    const w = s.width * unit;
    reach = Math.max(reach, s.position === "outside" ? w : s.position === "center" ? w / 2 : 0);
  }
  return reach;
}

/** Shrinks a blur until its sigma fits MAX_SIGMA: the factor (1, 2, 4 or 8). */
export function blurShrink(sigma: number): number {
  let f = 1;
  while (sigma / f > MAX_SIGMA && f < 8) f *= 2;
  return f;
}

/** Normalised Gaussian weights from the centre out (radius ceil(3 sigma), at most 48). */
export function gaussianWeights(sigma: number): number[] {
  const radius = Math.min(48, Math.ceil(3 * sigma));
  const w: number[] = [];
  for (let i = 0; i <= radius; i++) w.push(Math.exp(-(i * i) / (2 * sigma * sigma)));
  const sum = w.reduce((s, v, i) => s + (i === 0 ? v : 2 * v), 0);
  return w.map((v) => v / sum);
}

const NO_MIX: Rgba = [0, 0, 0, 0];
const mixOf = (hex: string | null): Rgba => (hex ? parseColour(hex) : NO_MIX);

/**
 * The passes that draw a laid-out text at a frame, placed by `view` (layout → output pixels) in a
 * frame of `size`. `states` are the glyphs' animation states (`glyphStates`), one per glyph.
 */
export function textScene(
  layout: TextLayout,
  frame: FrameText,
  states: readonly GlyphState[],
  view: Matrix,
  size: Size,
  atlases: FieldAtlases,
): TextScene {
  const unit = frame.unit;
  const viewScale = matrixScale(view);
  const spanOf = (g: TextLayout["glyphs"][number]): Style => {
    const index = layout.runs[g.run]?.style ?? 0;
    return (frame.spans[index] ?? frame.spans[0] ?? { style: undefined }).style as Style;
  };

  // Gradient ramps, one per distinct gradient fill.
  const rampRows: Float32Array[] = [];
  const rampIndex = new Map<string, number>();
  const rowOf = (stops: Style["fill"]["stops"]) => {
    const key = JSON.stringify(stops);
    let row = rampIndex.get(key);
    if (row === undefined) {
      row = rampRows.length;
      rampRows.push(gradientRamp(stops));
      rampIndex.set(key, row);
    }
    return row;
  };
  const bw = Math.max(layout.width, 1e-3);
  const bh = Math.max(layout.height, 1e-3);
  const gradientOf = (fill: Style["fill"]): [number, number, number, number] => {
    const cx = layout.width / 2;
    const cy = layout.height / 2;
    if (fill.kind === "linear") {
      const a = (fill.angle * Math.PI) / 180;
      const dx = Math.cos(a);
      const dy = Math.sin(a);
      const length = Math.max(1e-3, Math.abs(bw * dx) + Math.abs(bh * dy));
      return [dx / length, dy / length, 0.5 - (cx * dx + cy * dy) / length, 1];
    }
    if (fill.kind === "radial") return [cx, cy, 1 / Math.max(1e-3, Math.hypot(bw, bh) / 2), 2];
    return [0, 0, 0, 0];
  };

  // Each glyph's field, chosen by how far its own strokes and silhouettes reach.
  interface Placed {
    index: number;
    style: Style;
    state: GlyphState;
    matrix: Matrix;
    scale: number;
    atlas: number;
    page: number;
    rect: [number, number, number, number];
    uv: [number, number, number, number];
    fieldScale: number;
  }
  const placed: Placed[] = [];
  // Colour glyphs (emoji): their pictures, drawn by the browser from the same font bytes.
  const colourQuads: TextQuad[] = [];
  layout.glyphs.forEach((g, index) => {
    if (g.colour) {
      const state = states[index];
      const font = layout.fonts[g.font];
      if (!state || state.opacity <= 0 || !font) return;
      const matrix = multiply(view, state.matrix);
      const drawn = g.size * matrixScale(matrix);
      const picture = atlases.colour(font, g.glyph, layout.text.slice(g.start, g.end), drawn);
      if (!picture) return;
      const e = picture.entry;
      const k = g.size / e.rasterSize;
      const x0 = g.x + e.left * k;
      const y0 = g.y - e.top * k;
      colourQuads.push({
        shape: 2,
        atlas: picture.atlas,
        page: e.page,
        rect: [x0, y0, x0 + e.width * k, y0 + e.height * k],
        uv: [e.x, e.y, e.x + e.width, e.y + e.height],
        matrix,
        scale: matrixScale(matrix),
        radius: 0,
        outer: 0,
        inner: -1,
        soft: 1,
        color: [1, 1, 1, 1],
        gradient: [0, 0, 0, 0],
        row: 0,
        mix: NO_MIX,
        opacity: state.opacity,
      });
      return;
    }
    const style = spanOf(g);
    const state = states[index];
    if (!style || !state || state.opacity <= 0) return;
    const font = layout.fonts[g.font];
    if (!font) return;
    const drawn = g.size * viewScale;
    const reach = (strokeReach(style, unit) + state.blur) * viewScale + 2;
    const field = atlases.field(font, g.glyph, drawn, reach);
    if (!field) return;
    const atlas = atlases.list[field.atlas] as GlyphAtlas;
    const e = field.entry;
    const k = g.size / e.rasterSize;
    const x0 = g.x + e.left * k;
    const y0 = g.y - e.top * k;
    const matrix = multiply(view, state.matrix);
    const scale = matrixScale(matrix);
    placed.push({
      index,
      style,
      state,
      matrix,
      scale,
      atlas: field.atlas,
      page: e.page,
      rect: [x0, y0, x0 + e.width * k, y0 + e.height * k],
      uv: [e.x, e.y, e.x + e.width, e.y + e.height],
      // Field units → output pixels: 2 × spread field pixels, at k layout pixels each.
      fieldScale: 2 * atlas.sdfSpread * k * scale,
    });
  });

  const glyphQuad = (
    p: Placed,
    edges: { outer: number; inner: number },
    color: Rgba,
    mix: Rgba,
    gradient: [number, number, number, number] = [0, 0, 0, 0],
    row = 0,
    matrix: Matrix = p.matrix,
    shrink = 1,
  ): TextQuad => {
    const s = p.scale * shrink;
    return {
      shape: 0,
      atlas: p.atlas,
      page: p.page,
      rect: p.rect,
      uv: p.uv,
      matrix,
      scale: p.fieldScale * shrink,
      radius: 0,
      outer: edges.outer * s,
      inner: edges.inner < 0 ? -1 : edges.inner * s,
      soft: 1 + 2 * p.state.blur * s,
      color: premultiply(color),
      gradient,
      row,
      mix,
      opacity: p.state.opacity,
    };
  };

  const boxQuad = (
    box: [number, number, number, number],
    radius: number,
    matrix: Matrix,
    color: Rgba,
    opacity: number,
  ): TextQuad => {
    const scale = matrixScale(matrix);
    const pad = 2 / Math.max(scale, 1e-6);
    return {
      shape: 1,
      atlas: -1,
      page: 0,
      rect: [box[0] - pad, box[1] - pad, box[2] + pad, box[3] + pad],
      uv: box,
      matrix,
      scale,
      radius: Math.min(radius, (box[2] - box[0]) / 2, (box[3] - box[1]) / 2),
      outer: 0,
      inner: -1,
      soft: 1,
      color: premultiply(color),
      gradient: [0, 0, 0, 0],
      row: 0,
      mix: NO_MIX,
      opacity,
    };
  };

  const full: Size = size;
  const passes: TextPass[] = [];
  const push = (pass: TextPass) => {
    if (pass.quads.length > 0) passes.push(pass);
  };

  // 1. Boxes: the text's own (around the block or each line), runs' own, animators'.
  {
    const quads: TextQuad[] = [];
    const lines = layout.lines.filter((l) => l.width > 0);
    const base = frame.box;
    if (base.enabled && lines.length > 0) {
      const px = base.padding[0] * unit;
      const py = base.padding[1] * unit;
      const colour = parseColour(base.color);
      if (base.extent === "block") {
        const left = Math.min(...lines.map((l) => l.x));
        const right = Math.max(...lines.map((l) => l.x + l.width));
        const top = (layout.lines[0] as (typeof layout.lines)[number]).top;
        const last = layout.lines[layout.lines.length - 1] as (typeof layout.lines)[number];
        quads.push(
          boxQuad(
            [left - px, top - py, right + px, last.top + last.height + py],
            base.radius * unit,
            view,
            colour,
            1,
          ),
        );
      } else
        for (const l of lines)
          quads.push(
            boxQuad(
              [l.x - px, l.top - py, l.x + l.width + px, l.top + l.height + py],
              base.radius * unit,
              view,
              colour,
              1,
            ),
          );
    }
    // A run whose box differs from the text's: a box hugging the run on each line.
    for (const line of layout.lines)
      for (let r = line.runStart; r < line.runEnd; r++) {
        const run = layout.runs[r] as TextLayout["runs"][number];
        const box = frame.spans[run.style]?.style.box;
        if (!box?.enabled || sameJson(box, base) || run.width <= 0) continue;
        const px = box.padding[0] * unit;
        const py = box.padding[1] * unit;
        quads.push(
          boxQuad(
            [run.x - px, line.top - py, run.x + run.width + px, line.top + line.height + py],
            box.radius * unit,
            view,
            parseColour(box.color),
            1,
          ),
        );
      }
    // Animators' boxes: each glyph's cell, moved with it; a unit's cells join.
    for (const p of placed) {
      if (!p.state.box) continue;
      const g = layout.glyphs[p.index] as TextLayout["glyphs"][number];
      const line = layout.lines[g.line];
      if (!line) continue;
      const colour = parseColour(p.state.box);
      quads.push(
        boxQuad(
          [g.x, line.top, g.x + g.advance, line.top + line.height],
          0,
          p.matrix,
          [colour[0], colour[1], colour[2], 1],
          colour[3] * p.state.opacity,
        ),
      );
    }
    push({ kind: "box", quads, size: full, sigma: 0 });
  }

  // 2 and 3. Shadows and glows: the silhouette (fill and strokes), blurred, per distinct setting.
  const silhouette = (p: Placed) => ({ outer: strokeReach(p.style, unit), inner: -1 });
  const blurred = (
    kind: "shadow" | "glow",
    groups: Map<string, { sigma: number; offset: [number, number]; members: Placed[] }>,
    colourOf: (p: Placed) => Rgba,
    mixFor: (p: Placed) => Rgba,
  ) => {
    for (const group of groups.values()) {
      const sigma = group.sigma * viewScale;
      const shrink = sigma > 0.25 ? blurShrink(sigma) : 1;
      const small: Size =
        shrink === 1
          ? full
          : { width: Math.ceil(full.width / shrink), height: Math.ceil(full.height / shrink) };
      const sx = small.width / full.width;
      const sy = small.height / full.height;
      const quads = group.members.map((p) => {
        // The offset is in the text's own space (it turns with the text, not with a glyph).
        const shifted = multiply(view, [1, 0, 0, 1, group.offset[0], group.offset[1]]);
        const toSmall: Matrix = [sx, 0, 0, sy, 0, 0];
        const matrix = multiply(toSmall, multiply(shifted, p.state.matrix));
        return glyphQuad(
          p,
          silhouette(p),
          colourOf(p),
          mixFor(p),
          [0, 0, 0, 0],
          0,
          matrix,
          Math.sqrt(sx * sy),
        );
      });
      push({
        kind,
        quads,
        size: small,
        sigma: sigma > 0.25 ? sigma * Math.sqrt(sx * sy) : 0,
      });
    }
  };
  {
    const groups = new Map<
      string,
      { sigma: number; offset: [number, number]; members: Placed[] }
    >();
    for (const p of placed) {
      const s = p.style.shadow;
      if (!s.enabled) continue;
      const key = `${s.offset[0]},${s.offset[1]},${s.blur}`;
      let group = groups.get(key);
      if (!group) {
        group = {
          sigma: (s.blur * unit) / 2,
          offset: [s.offset[0] * unit, s.offset[1] * unit],
          members: [],
        };
        groups.set(key, group);
      }
      group.members.push(p);
    }
    blurred(
      "shadow",
      groups,
      (p) => parseColour(p.style.shadow.color),
      (p) => mixOf(p.state.shadow),
    );
  }
  {
    const groups = new Map<
      string,
      { sigma: number; offset: [number, number]; members: Placed[] }
    >();
    for (const p of placed) {
      const g = p.style.glow;
      if (!g.enabled || g.strength <= 0) continue;
      const key = `${g.radius}`;
      let group = groups.get(key);
      if (!group) {
        group = { sigma: (g.radius * unit) / 2, offset: [0, 0], members: [] };
        groups.set(key, group);
      }
      group.members.push(p);
    }
    blurred(
      "glow",
      groups,
      (p) => {
        const c = parseColour(p.style.glow.color);
        return [c[0], c[1], c[2], c[3] * p.style.glow.strength];
      },
      () => NO_MIX,
    );
  }

  // 4 to 6. Strokes and the fill.
  const strokes = Math.max(0, ...placed.map((p) => p.style.strokes.length));
  const strokePass = (positions: readonly string[]) => {
    for (let i = 0; i < strokes; i++) {
      const quads: TextQuad[] = [];
      for (const p of placed) {
        const s = p.style.strokes[i];
        if (!s || !positions.includes(s.position) || s.width <= 0) continue;
        const w = s.width * unit;
        const edges =
          s.position === "outside"
            ? { outer: w, inner: -1 }
            : s.position === "center"
              ? { outer: w / 2, inner: w / 2 }
              : { outer: 0, inner: w };
        quads.push(glyphQuad(p, edges, parseColour(s.color), mixOf(p.state.stroke)));
      }
      push({ kind: "stroke", quads, size: full, sigma: 0 });
    }
  };
  strokePass(["outside"]);
  push({
    kind: "fill",
    size: full,
    sigma: 0,
    quads: placed.map((p) => {
      const fill = p.style.fill;
      return fill.kind === "solid"
        ? glyphQuad(p, { outer: 0, inner: -1 }, parseColour(fill.color), mixOf(p.state.fill))
        : glyphQuad(
            p,
            { outer: 0, inner: -1 },
            [1, 1, 1, 1],
            mixOf(p.state.fill),
            gradientOf(fill),
            rowOf(fill.stops),
          );
    }),
  });
  strokePass(["center", "inside"]);
  // 7. Colour glyphs, over everything of the text (they have no strokes of their own).
  push({ kind: "colour", quads: colourQuads, size: full, sigma: 0 });

  const ramps = new Float32Array(Math.max(1, rampRows.length) * RAMP_SIZE * 4);
  rampRows.forEach((row, i) => ramps.set(row, i * RAMP_SIZE * 4));
  return { passes, ramps, rows: Math.max(1, rampRows.length), atlases: atlases.list };
}

/** A text graph clip at clip time `t` on an output of `size`: its `FrameText` (core). */
export const frameTextFor = (
  text: GraphText,
  t: number,
  size: Size,
  captionStyle?: CaptionStyleResolver,
): FrameText => frameTextAt(text, t, size.width, size.height, captionStyle);

// ---------------------------------------------------------------------------------------------
// Shading: written once for the CPU (the GPU shader in text-runtime.ts says the same in GLSL)

/**
 * A glyph field's value at texel position (x, y) counted from the entry's corner, bilinear, kept
 * inside the entry's texels (so the result does not depend on where the atlas put the glyph).
 */
export function fieldAt(
  data: Uint8Array,
  pageSize: number,
  uv: readonly [number, number, number, number],
  x: number,
  y: number,
): number {
  const fx = x - 0.5;
  const fy = y - 0.5;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const tx = fx - x0;
  const ty = fy - y0;
  const cx = (i: number) => uv[0] + Math.min(uv[2] - uv[0] - 1, Math.max(0, i));
  const cy = (i: number) => uv[1] + Math.min(uv[3] - uv[1] - 1, Math.max(0, i));
  const at = (i: number, j: number) => (data[cy(j) * pageSize + cx(i)] ?? 0) / 255;
  const top = at(x0, y0) * (1 - tx) + at(x0 + 1, y0) * tx;
  const bottom = at(x0, y0 + 1) * (1 - tx) + at(x0 + 1, y0 + 1) * tx;
  return top * (1 - ty) + bottom * ty;
}

/**
 * A colour picture's premultiplied RGBA (0..1) at texel position (x, y) counted from the entry's
 * corner, bilinear and kept inside the entry's texels, as `fieldAt` reads a field.
 */
export function colourAt(
  data: Uint8Array,
  pageSize: number,
  uv: readonly [number, number, number, number],
  x: number,
  y: number,
): [number, number, number, number] {
  const fx = x - 0.5;
  const fy = y - 0.5;
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const tx = fx - x0;
  const ty = fy - y0;
  const cx = (i: number) => uv[0] + Math.min(uv[2] - uv[0] - 1, Math.max(0, i));
  const cy = (i: number) => uv[1] + Math.min(uv[3] - uv[1] - 1, Math.max(0, i));
  const out: [number, number, number, number] = [0, 0, 0, 0];
  for (let k = 0; k < 4; k++) {
    const at = (i: number, j: number) => (data[(cy(j) * pageSize + cx(i)) * 4 + k] ?? 0) / 255;
    const top = at(x0, y0) * (1 - tx) + at(x0 + 1, y0) * tx;
    const bottom = at(x0, y0 + 1) * (1 - tx) + at(x0 + 1, y0 + 1) * tx;
    out[k] = top * (1 - ty) + bottom * ty;
  }
  return out;
}

/** Signed distance from a rounded box (centre-relative point, half size, radius); < 0 inside. */
export function roundBoxDistance(
  px: number,
  py: number,
  hx: number,
  hy: number,
  r: number,
): number {
  const qx = Math.abs(px) - hx + r;
  const qy = Math.abs(py) - hy + r;
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
}

const ramp = (d: number, soft: number) => Math.min(1, Math.max(0, d / soft + 0.5));

/** A quad's coverage from a signed distance in pixels (positive inside). */
export function quadCoverage(q: TextQuad, d: number): number {
  const outer = ramp(d + q.outer, q.soft);
  return q.inner < 0 ? outer : Math.max(0, outer - ramp(d - q.inner, q.soft));
}

/** A quad's premultiplied colour at layout point (x, y). */
export function quadColour(
  q: TextQuad,
  ramps: Float32Array,
  x: number,
  y: number,
): [number, number, number, number] {
  let c: number[] = q.color;
  const kind = q.gradient[3];
  if (kind > 0) {
    const t =
      kind === 1
        ? q.gradient[0] * x + q.gradient[1] * y + q.gradient[2]
        : Math.hypot(x - q.gradient[0], y - q.gradient[1]) * q.gradient[2];
    const f = Math.min(1, Math.max(0, t)) * (RAMP_SIZE - 1);
    const i0 = Math.min(RAMP_SIZE - 2, Math.floor(f));
    const w = f - i0;
    const o = (q.row * RAMP_SIZE + i0) * 4;
    c = [0, 1, 2, 3].map((k) => (ramps[o + k] ?? 0) * (1 - w) + (ramps[o + 4 + k] ?? 0) * w);
  }
  const a = c[3] ?? 0;
  if (q.mix[3] > 0 && a > 0)
    c = [0, 1, 2].map(
      (k) => ((c[k] ?? 0) / a + ((q.mix[k] as number) - (c[k] ?? 0) / a) * q.mix[3]) * a,
    );
  return [c[0] ?? 0, c[1] ?? 0, c[2] ?? 0, a];
}

/** A pass's shape at target pixel centre (x, y): its premultiplied colour, or null outside it. */
export function quadAt(
  q: TextQuad,
  scene: TextScene,
  inverse: Matrix,
  x: number,
  y: number,
): [number, number, number, number] | null {
  const lx = inverse[0] * x + inverse[2] * y + inverse[4];
  const ly = inverse[1] * x + inverse[3] * y + inverse[5];
  const [x0, y0, x1, y1] = q.rect;
  if (lx < x0 || lx >= x1 || ly < y0 || ly >= y1) return null;
  if (q.shape === 2) {
    // A colour glyph: its picture (premultiplied), bilinear inside its entry, by its opacity.
    const page = scene.atlases[q.atlas]?.colourPages[q.page];
    if (!page) return null;
    const u = ((lx - x0) / (x1 - x0)) * (q.uv[2] - q.uv[0]);
    const v = ((ly - y0) / (y1 - y0)) * (q.uv[3] - q.uv[1]);
    const c = colourAt(page.data, page.size, q.uv, u, v);
    if (c[3] <= 0 && c[0] <= 0 && c[1] <= 0 && c[2] <= 0) return null;
    return [c[0] * q.opacity, c[1] * q.opacity, c[2] * q.opacity, c[3] * q.opacity];
  }
  let d: number;
  if (q.shape === 0) {
    const atlas = scene.atlases[q.atlas];
    const page = atlas?.pages[q.page];
    if (!atlas || !page) return null;
    const u = ((lx - x0) / (x1 - x0)) * (q.uv[2] - q.uv[0]);
    const v = ((ly - y0) / (y1 - y0)) * (q.uv[3] - q.uv[1]);
    d = (fieldAt(page.data, page.size, q.uv, u, v) - 0.5) * q.scale;
  } else {
    const [bx0, by0, bx1, by1] = q.uv;
    d =
      -roundBoxDistance(
        lx - (bx0 + bx1) / 2,
        ly - (by0 + by1) / 2,
        (bx1 - bx0) / 2,
        (by1 - by0) / 2,
        q.radius,
      ) * q.scale;
  }
  const cover = quadCoverage(q, d) * q.opacity;
  if (cover <= 0) return null;
  const c = quadColour(q, scene.ramps, lx, ly);
  return [c[0] * cover, c[1] * cover, c[2] * cover, c[3] * cover];
}

/** The inverse of an affine matrix. */
export function invert(m: Matrix): Matrix {
  const det = m[0] * m[3] - m[1] * m[2];
  const k = det === 0 ? 0 : 1 / det;
  const a = m[3] * k;
  const b = -m[1] * k;
  const c = -m[2] * k;
  const d = m[0] * k;
  return [a, b, c, d, -(a * m[4] + c * m[5]), -(b * m[4] + d * m[5])];
}
