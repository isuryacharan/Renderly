// Text engine page (S4.1), driven by `pnpm test:text` (scripts/text-e2e.mjs):
// - reference strings in eight scripts and emoji, laid out by @renderly/text and drawn by its GPU
//   glyph renderer, against the browser's own canvas text with the same font files;
// - negative controls (reversed right-to-left glyphs, unshaped text, one glyph moved) that the
//   comparison must reject;
// - atlas quality at small and very large sizes against exact CPU coverage, and atlas memory;
// - atlas eviction on the GPU (a tiny atlas gives the same picture as a large one);
// - layout time for 2,000 glyphs, and frame times while every glyph animates.

import "@renderly/ui/fonts.css";
import "@renderly/ui/styles.css";
import "./spike.css";
import {
  GlyphAtlas,
  GlyphInstances,
  KIND_COLOUR,
  NOTO_FALLBACK,
  STATIC_FLOATS,
  bitmapOrigin,
  subpixelShift,
  TextEngine,
  fontKeyId,
  rasterise,
  scriptOf,
  type AtlasMode,
  type FontKey,
  type LayoutGlyph,
  type LayoutLine,
  type LoadedFont,
  type MemoryAccount,
  type TextInput,
  type TextLayout,
} from "@renderly/text";
import { GlyphRenderer, canvasColourRasteriser } from "@renderly/text/gpu";
import * as THREE from "three";

const FILES: Record<string, string> = {
  "Noto Sans": "NotoSans.ttf",
  "Noto Sans Arabic": "NotoSansArabic.ttf",
  "Noto Sans Hebrew": "NotoSansHebrew.ttf",
  "Noto Sans Devanagari": "NotoSansDevanagari.ttf",
  "Noto Sans Tamil": "NotoSansTamil.ttf",
  "Noto Sans Thai": "NotoSansThai.ttf",
  "Noto Sans JP": "NotoSansJP.ttf",
  "Noto Color Emoji": "NotoColorEmoji.ttf",
};

const fontBytes = new Map<string, Promise<ArrayBuffer>>();
const fetchFont = (family: string) => {
  let p = fontBytes.get(family);
  if (!p) {
    p = fetch(`/__text-fonts/${FILES[family]}`).then((r) => {
      if (!r.ok) throw new Error(`${family}: HTTP ${r.status} (run node scripts/fetch-fonts.mjs)`);
      return r.arrayBuffer();
    });
    fontBytes.set(family, p);
  }
  return p;
};

const provider = {
  async load(key: FontKey) {
    if (!FILES[key.family]) return null;
    return new Uint8Array(await fetchFont(key.family));
  },
};

const regular = (family: string): FontKey => ({ family, weight: 400, italic: false });

interface Case {
  id: string;
  text: string;
  font: string;
  /** What the case shows. */
  about: string;
}

const CASES: Case[] = [
  {
    id: "latin",
    font: "Noto Sans",
    text: "Sphinx of black quartz, judge my vow. AVAWAY fi ffl",
    about: "kerning, ligatures",
  },
  {
    id: "arabic",
    font: "Noto Sans Arabic",
    text: "مرحبا بالعالم، كيف حالك؟ لا إله ١٢٣",
    about: "joining, lam-alef, right to left, Arabic digits",
  },
  {
    id: "hebrew",
    font: "Noto Sans Hebrew",
    text: "שָׁלוֹם עוֹלָם, מה נשמע? 2024",
    about: "points (mark positioning), right to left with numbers",
  },
  {
    id: "devanagari",
    font: "Noto Sans Devanagari",
    text: "नमस्ते क्षत्रिय श्री हिन्दी द्वारा",
    about: "conjuncts, reordered vowel signs",
  },
  {
    id: "tamil",
    font: "Noto Sans Tamil",
    text: "வணக்கம் தமிழ் ஸ்ரீ கொ",
    about: "split vowels, ligatures",
  },
  { id: "thai", font: "Noto Sans Thai", text: "สวัสดีครับ ภาษาไทย น้ำ ปู่", about: "stacked marks" },
  {
    id: "cjk",
    font: "Noto Sans JP",
    text: "漢字とかな、日本語のテキストです",
    about: "ideographs, kana, full-width comma",
  },
  {
    id: "emoji",
    font: "Noto Sans",
    text: "Hi 👩‍👩‍👧 👍🏽 🇯🇵 😀 ✨",
    about: "colour glyphs, ZWJ sequences, modifiers, flags",
  },
  {
    id: "bidi",
    font: "Noto Sans",
    text: "Renderly שלום (עולם) and مرحبا 123!",
    about: "mixed directions, mirrored brackets, fallback",
  },
];

/** The fonts the browser gets, in the order our chain tries them for this text. */
function chainFamilies(c: Case): string[] {
  const families = [c.font];
  const scripts = new Set<string>();
  for (const ch of c.text) scripts.add(scriptOf(ch.codePointAt(0) as number));
  for (const [script, keys] of Object.entries(NOTO_FALLBACK.byScript))
    if (scripts.has(script)) for (const k of keys) families.push(k.family);
  for (const k of NOTO_FALLBACK.common) families.push(k.family);
  for (const k of NOTO_FALLBACK.emoji) families.push(k.family);
  return [...new Set(families)];
}

class Account implements MemoryAccount {
  used = 0;
  peak = 0;
  private readonly items = new Map<string, number>();
  constructor(readonly ceiling: number) {}
  reserve(key: string, bytes: number) {
    const next = this.used - (this.items.get(key) ?? 0) + bytes;
    if (next > this.ceiling) return false;
    this.items.set(key, bytes);
    this.used = next;
    this.peak = Math.max(this.peak, next);
    return true;
  }
  release(key: string) {
    this.used -= this.items.get(key) ?? 0;
    this.items.delete(key);
  }
}

const out = document.getElementById("out") as HTMLElement;
const canvas = document.createElement("canvas");
canvas.width = 1920;
canvas.height = 1080;
canvas.style.width = "960px";
canvas.style.display = "block";
out.append(canvas);
const renderer = new THREE.WebGLRenderer({
  canvas,
  antialias: false,
  alpha: true,
  premultipliedAlpha: true,
});
renderer.setPixelRatio(1);
renderer.setSize(1920, 1080, false);
renderer.autoClear = false;

const colour = canvasColourRasteriser();
let engine: TextEngine;
const accounts = { bitmap: new Account(256 << 20), sdf: new Account(256 << 20) };
const atlases: Record<AtlasMode, { atlas: GlyphAtlas; gpu: GlyphRenderer }> = {} as never;
for (const mode of ["bitmap", "sdf"] as const) {
  const atlas = new GlyphAtlas(
    { mode, memory: accounts[mode], name: `text-${mode}` },
    colour.rasterise,
  );
  atlases[mode] = { atlas, gpu: new GlyphRenderer(atlas) };
}

async function ready() {
  engine = await TextEngine.create(provider);
  for (const [family, file] of Object.entries(FILES)) {
    void file;
    const face = new FontFace(`RL ${family}`, await fetchFont(family));
    await face.load();
    document.fonts.add(face);
  }
  for (const c of CASES) await engine.prepare(inputOf(c, 48));
  await colour.prepare([...new Set(CASES.flatMap((c) => engine.layout(inputOf(c, 48)).fonts))]);
}

const inputOf = (c: Case, size: number): TextInput => ({
  text: c.text,
  style: { font: regular(c.font), size },
});

/** Pixels of a target, rows top first, RGBA. */
function readTarget(target: THREE.WebGLRenderTarget): Uint8Array {
  const { width: w, height: h } = target;
  const raw = new Uint8Array(w * h * 4);
  renderer.readRenderTargetPixels(target, 0, 0, w, h, raw);
  const rows = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++)
    rows.set(raw.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4);
  return rows;
}

/** Draws a layout white on transparent at (ox, oy) with an atlas mode; rows top first. */
function renderLayout(
  layout: TextLayout,
  mode: AtlasMode,
  w: number,
  h: number,
  ox: number,
  oy: number,
  options: {
    atlas?: { atlas: GlyphAtlas; gpu: GlyphRenderer };
    mutate?: (i: GlyphInstances) => void;
  } = {},
): { pixels: Uint8Array; instances: GlyphInstances } {
  const { atlas, gpu } = options.atlas ?? atlases[mode];
  atlas.beginFrame();
  const instances = new GlyphInstances(layout, atlas);
  options.mutate?.(instances);
  const target = new THREE.WebGLRenderTarget(w, h, {
    type: THREE.UnsignedByteType,
    depthBuffer: false,
  });
  renderer.setRenderTarget(target);
  renderer.setClearColor(0x000000, 0);
  renderer.clear();
  gpu.draw(renderer, target, instances, { view: new THREE.Matrix3().makeTranslation(ox, oy) });
  const pixels = readTarget(target);
  target.dispose();
  return { pixels, instances };
}

function renderBrowser(
  c: Case,
  size: number,
  w: number,
  h: number,
  ox: number,
  baseline: number,
  rtl: boolean,
) {
  const cv = new OffscreenCanvas(w, h);
  const ctx = cv.getContext("2d", {
    willReadFrequently: true,
  }) as OffscreenCanvasRenderingContext2D;
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = "#fff";
  ctx.font = `${size}px ${chainFamilies(c)
    .map((f) => `"RL ${f}"`)
    .join(", ")}`;
  ctx.direction = rtl ? "rtl" : "ltr";
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillText(c.text, ox, baseline);
  return {
    pixels: new Uint8Array(ctx.getImageData(0, 0, w, h).data.buffer),
    width: ctx.measureText(c.text).width,
  };
}

interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

function inkBox(p: Uint8Array, w: number, h: number, threshold = 64): Box | null {
  let x0 = w;
  let y0 = h;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      if (Math.max(p[i] as number, p[i + 1] as number, p[i + 2] as number) > threshold) {
        x0 = Math.min(x0, x);
        y0 = Math.min(y0, y);
        x1 = Math.max(x1, x);
        y1 = Math.max(y1, y);
      }
    }
  return x1 < 0 ? null : { x0, y0, x1: x1 + 1, y1: y1 + 1 };
}

/** Two 3 × 3 box blurs (close to a Gaussian of σ ≈ 0.8 px) of the RGB channels. */
function blur(p: Uint8Array, w: number, h: number): Float32Array {
  let a = new Float32Array(w * h * 3);
  for (let i = 0; i < w * h; i++) for (let c = 0; c < 3; c++) a[i * 3 + c] = p[i * 4 + c] as number;
  for (let pass = 0; pass < 2; pass++) {
    const b = new Float32Array(w * h * 3);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++)
        for (let c = 0; c < 3; c++) {
          let s = 0;
          for (let dy = -1; dy <= 1; dy++)
            for (let dx = -1; dx <= 1; dx++) {
              const xx = Math.min(w - 1, Math.max(0, x + dx));
              const yy = Math.min(h - 1, Math.max(0, y + dy));
              s += a[(yy * w + xx) * 3 + c] as number;
            }
          b[(y * w + x) * 3 + c] = s / 9;
        }
    a = b;
  }
  return a;
}

export interface Difference {
  /** Mean absolute difference (0-255) over the inked area of either picture. */
  mean: number;
  /** Share of inked pixels whose blurred pictures differ by more than 32 steps in any channel. */
  outliers: number;
  /** Largest blurred difference. */
  maxBlurred: number;
  /** How far the ink boxes' edges are apart, pixels (largest of the four). */
  boxDelta: number;
  inked: number;
}

function difference(a: Uint8Array, b: Uint8Array, w: number, h: number): Difference {
  const ba = blur(a, w, h);
  const bb = blur(b, w, h);
  let sum = 0;
  let inked = 0;
  let outliers = 0;
  let maxBlurred = 0;
  for (let i = 0; i < w * h; i++) {
    let ink = false;
    for (let c = 0; c < 3; c++)
      if ((a[i * 4 + c] as number) > 16 || (b[i * 4 + c] as number) > 16) ink = true;
    if (!ink) continue;
    inked++;
    let worst = 0;
    for (let c = 0; c < 3; c++) {
      sum += Math.abs((a[i * 4 + c] as number) - (b[i * 4 + c] as number)) / 3;
      worst = Math.max(worst, Math.abs((ba[i * 3 + c] as number) - (bb[i * 3 + c] as number)));
    }
    maxBlurred = Math.max(maxBlurred, worst);
    if (worst > 32) outliers++;
  }
  const ka = inkBox(a, w, h);
  const kb = inkBox(b, w, h);
  const boxDelta =
    ka && kb
      ? Math.max(
          Math.abs(ka.x0 - kb.x0),
          Math.abs(ka.x1 - kb.x1),
          Math.abs(ka.y0 - kb.y0),
          Math.abs(ka.y1 - kb.y1),
        )
      : Infinity;
  return {
    mean: inked ? sum / inked : 0,
    outliers: inked ? outliers / inked : 0,
    maxBlurred,
    boxDelta,
    inked,
  };
}

function show(
  label: string,
  pictures: { name: string; pixels: Uint8Array }[],
  w: number,
  h: number,
) {
  const row = document.createElement("div");
  row.dataset.case = label;
  const title = document.createElement("p");
  title.textContent = label;
  row.append(title);
  for (const p of pictures) {
    const cv = document.createElement("canvas");
    cv.width = w;
    cv.height = h;
    cv.title = p.name;
    const img = new ImageData(new Uint8ClampedArray(p.pixels), w, h);
    for (let i = 3; i < img.data.length; i += 4) img.data[i] = 255;
    (cv.getContext("2d") as CanvasRenderingContext2D).putImageData(img, 0, 0);
    row.append(cv);
  }
  out.append(row);
}

const decode = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const encode = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);

/**
 * Our picture (premultiplied, display space, over transparent) composited over black in linear
 * light, as the browser composites text: its antialiased edges follow the sRGB transfer of the
 * coverage (measured: see the decision record). Shapes and positions are unchanged.
 */
function overBlackLinear(p: Uint8Array): Uint8Array {
  const out = new Uint8Array(p.length);
  for (let i = 0; i < p.length; i += 4) {
    const a = (p[i + 3] as number) / 255;
    for (let c = 0; c < 3; c++) {
      const straight = a > 0 ? Math.min(1, (p[i + c] as number) / 255 / a) : 0;
      out[i + c] = Math.round(encode(decode(straight) * a) * 255);
    }
    out[i + 3] = 255;
  }
  return out;
}

/** Integer baselines, as the browser draws horizontal text. */
function snapBaselines(layout: TextLayout): TextLayout {
  return { ...layout, glyphs: layout.glyphs.map((g) => ({ ...g, y: Math.round(g.y) })) };
}

const SIZE = 48;
const PAD = 24;

function compareCase(id: string, mode: AtlasMode, control?: "reversed" | "unshaped" | "moved") {
  const c = CASES.find((x) => x.id === id) as Case;
  let layout = snapBaselines(engine.layout(inputOf(c, SIZE)));
  const line = layout.lines[0] as LayoutLine;
  const rtl = line.level === 1;
  if (control === "reversed") {
    // Every right-to-left run's glyphs in logical instead of visual order.
    const glyphs = layout.glyphs.map((g) => ({ ...g }));
    for (const run of layout.runs) {
      if (!(run.level & 1)) continue;
      const ids = glyphs.slice(run.glyphStart, run.glyphEnd).map((g) => g.glyph);
      ids.reverse().forEach(
        (gid, k) =>
          ((
            glyphs[run.glyphStart + k] as {
              glyph: number;
              font: number;
              size: number;
              x: number;
              y: number;
              advance: number;
              level: number;
              start: number;
              end: number;
              grapheme: number;
              word: number;
              line: number;
              run: number;
              colour: boolean;
            }
          ).glyph = gid),
      );
    }
    layout = { ...layout, glyphs };
  } else if (control === "unshaped") {
    // Each character's nominal glyph and advance, left to right: no GSUB, GPOS or reordering.
    const font = layout.fonts[(layout.glyphs[0] as LayoutGlyph).font] as LoadedFont;
    const scale = SIZE / font.upem;
    let x = 0;
    const glyphs = [];
    for (const ch of c.text) {
      const gid = font.font.nominalGlyph(ch.codePointAt(0) as number) ?? 0;
      const g = { ...(layout.glyphs[0] as LayoutGlyph), glyph: gid, x, colour: false };
      x += font.font.glyphHAdvance(gid) * scale;
      glyphs.push(g);
    }
    layout = { ...layout, glyphs };
  } else if (control === "moved") {
    const glyphs = layout.glyphs.map((g) => ({ ...g }));
    const k = Math.floor(glyphs.length / 2);
    (
      glyphs[k] as {
        glyph: number;
        font: number;
        size: number;
        x: number;
        y: number;
        advance: number;
        level: number;
        start: number;
        end: number;
        grapheme: number;
        word: number;
        line: number;
        run: number;
        colour: boolean;
      }
    ).x += 2;
    layout = { ...layout, glyphs };
  }
  const w = Math.ceil(layout.width) + 2 * PAD;
  const h = Math.ceil(line.height) + 2 * PAD;
  // Text glyphs composited in linear light, colour glyphs (pictures) as they are: two passes.
  const only = (colourGlyphs: boolean) => (inst: GlyphInstances) => {
    for (let i = 0; i < inst.count; i++)
      if ((inst.statics[i * STATIC_FLOATS + 9] === KIND_COLOUR) !== colourGlyphs)
        inst.setOpacity(i, 0);
  };
  const drawn = renderLayout(layout, mode, w, h, PAD, PAD, { mutate: only(false) });
  const colourPass = renderLayout(layout, mode, w, h, PAD, PAD, { mutate: only(true) }).pixels;
  const linear = overBlackLinear(drawn.pixels);
  for (let i = 0; i < linear.length; i++)
    if (i % 4 !== 3) linear[i] = Math.min(255, (linear[i] as number) + (colourPass[i] as number));
  const ours = { ...drawn, pixels: linear };
  const browser = renderBrowser(c, SIZE, w, h, PAD, PAD + Math.round(line.baseline), rtl);
  const d = difference(ours.pixels, browser.pixels, w, h);
  const diffPixels = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h * 4; i++)
    diffPixels[i] =
      i % 4 === 3
        ? 255
        : Math.min(255, Math.abs((ours.pixels[i] as number) - (browser.pixels[i] as number)) * 2);
  show(
    `${id} ${mode}${control ? ` (control: ${control})` : ""}`,
    [
      { name: "ours", pixels: ours.pixels },
      { name: "browser", pixels: browser.pixels },
      { name: "difference ×2", pixels: diffPixels },
    ],
    w,
    h,
  );
  return {
    id,
    mode,
    control: control ?? null,
    about: c.about,
    fonts: layout.fonts.map((f) => f.key.family),
    runs: layout.runs.length,
    glyphs: layout.glyphs.length,
    level: line.level,
    width: line.width,
    browserWidth: browser.width,
    missing: layout.missing,
    dropped: ours.instances.dropped,
    ...d,
  };
}

/** Exact coverage of a layout (white), composited with "over", rows top first. */
function referenceCoverage(
  layout: TextLayout,
  w: number,
  h: number,
  ox: number,
  oy: number,
  /** Subpixel steps to round positions to, as the bitmap atlas does; 0 for exact positions. */
  steps = 0,
): Uint8Array {
  const acc = new Float32Array(w * h);
  for (const g of layout.glyphs) {
    const font = layout.fonts[g.font] as LoadedFont;
    const x = ox + g.x;
    const fx = steps ? bitmapOrigin(x, steps) : Math.floor(x);
    const shift = steps ? subpixelShift(x, steps) : x - fx;
    const bm = rasterise(font.outline(g.glyph), font.box(g.glyph), font.upem, g.size, shift);
    if (!bm) continue;
    const y0 = Math.round(oy + g.y) - bm.top;
    const x0 = fx + bm.left;
    for (let y = 0; y < bm.height; y++)
      for (let xx = 0; xx < bm.width; xx++) {
        const px = x0 + xx;
        const py = y0 + y;
        if (px < 0 || py < 0 || px >= w || py >= h) continue;
        const a = bm.coverage[y * bm.width + xx] as number;
        const k = py * w + px;
        acc[k] = (acc[k] as number) + a * (1 - (acc[k] as number));
      }
  }
  const outPixels = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const v = Math.round((acc[i] as number) * 255);
    outPixels[i * 4] = outPixels[i * 4 + 1] = outPixels[i * 4 + 2] = outPixels[i * 4 + 3] = v;
  }
  return outPixels;
}

function atlasQuality(size: number) {
  const text = size >= 200 ? "Rga&" : "Rgafx@&8 quality";
  const results = [];
  for (const mode of ["bitmap", "sdf"] as const) {
    const account = new Account(1 << 30);
    const atlas = new GlyphAtlas(
      { mode, memory: account, name: `quality-${mode}`, pageSize: 1024 },
      null,
    );
    const gpu = new GlyphRenderer(atlas);
    const layout = snapBaselines(
      engine.layout({ text, style: { font: regular("Noto Sans"), size } }),
    );
    const w = Math.ceil(layout.width) + 2 * PAD;
    const h = Math.ceil(layout.height) + 2 * PAD;
    const t0 = performance.now();
    const ours = renderLayout(layout, mode, w, h, PAD, PAD, { atlas: { atlas, gpu } });
    const ms = performance.now() - t0;
    const ref = referenceCoverage(layout, w, h, PAD, PAD);
    // The same glyphs at the positions the bitmap atlas rounds to: the atlas's own fidelity.
    const same =
      mode === "bitmap" ? referenceCoverage(layout, w, h, PAD, PAD, atlas.subpixel) : ref;
    let fidelity = 0;
    let fidelityMax = 0;
    let fidelityN = 0;
    for (let i = 0; i < w * h; i++) {
      const a = ours.pixels[i * 4 + 3] as number;
      const b = same[i * 4 + 3] as number;
      if (a < 2 && b < 2) continue;
      fidelityN++;
      fidelity += Math.abs(a - b);
      fidelityMax = Math.max(fidelityMax, Math.abs(a - b));
    }
    let sum = 0;
    let inked = 0;
    let max = 0;
    let over16 = 0;
    for (let i = 0; i < w * h; i++) {
      const a = ours.pixels[i * 4 + 3] as number;
      const b = ref[i * 4 + 3] as number;
      if (a < 2 && b < 2) continue;
      inked++;
      const d = Math.abs(a - b);
      sum += d;
      max = Math.max(max, d);
      if (d > 16) over16++;
    }
    let texels = 0;
    for (const p of atlas.pages) for (const s of p.shelves) texels += s.x * s.height;
    show(
      `atlas ${mode} at ${size}px`,
      [
        { name: "ours", pixels: ours.pixels },
        { name: "exact", pixels: ref },
      ],
      w,
      h,
    );
    results.push({
      mode,
      size,
      text,
      mean: inked ? sum / inked : 0,
      max,
      over16: inked ? over16 / inked : 0,
      fidelity: fidelityN ? fidelity / fidelityN : 0,
      fidelityMax,
      glyphs: atlas.glyphCount,
      texelsUsed: texels,
      bytesPerGlyph: Math.round(texels / Math.max(1, atlas.glyphCount)),
      atlasBytes: atlas.bytes,
      rasterMs: atlas.stats.rasterMs,
      firstDrawMs: ms,
    });
    gpu.dispose();
    atlas.dispose();
  }
  return results;
}

/** A small atlas that must evict while cycling through many CJK glyphs draws what a large one does. */
function eviction() {
  // Three pages of about 30 glyphs each; each frame needs 20, the lines hold about 150 kinds.
  const account = new Account(3 * 256 * 256);
  const small = new GlyphAtlas(
    { mode: "bitmap", pageSize: 256, maxPages: 8, memory: account, name: "small" },
    null,
  );
  const smallGpu = new GlyphRenderer(small);
  const lines = [
    "春眠不覚暁処処聞啼鳥夜来風雨声花落知多少",
    "国破山河在城春草木深感時花濺涙恨別鳥驚心",
    "白日依山尽黄河入海流欲窮千里目更上一層楼",
    "千山鳥飛絶万径人蹤滅孤舟蓑笠翁独釣寒江雪",
    "朝辞白帝彩雲間千里江陵一日還両岸猿声啼不",
    "床前看月光疑是地上霜挙頭望山月低頭思故郷",
    "君自故郷来応知故郷事来日綺窓前寒梅著花未",
    "移舟泊煙渚日暮客愁新野曠天低樹江清月近人",
  ];
  let mismatched = 0;
  let worst = 0;
  let dropped = 0;
  for (let round = 0; round < 3; round++)
    for (const text of lines) {
      const layout = snapBaselines(
        engine.layout({ text, style: { font: regular("Noto Sans JP"), size: 40 } }),
      );
      const w = Math.ceil(layout.width) + 2 * PAD;
      const h = Math.ceil(layout.height) + 2 * PAD;
      const a = renderLayout(layout, "bitmap", w, h, PAD, PAD, {
        atlas: { atlas: small, gpu: smallGpu },
      });
      const b = renderLayout(layout, "bitmap", w, h, PAD, PAD);
      dropped += a.instances.dropped;
      let differs = 0;
      for (let i = 0; i < a.pixels.length; i++) {
        const d = Math.abs((a.pixels[i] as number) - (b.pixels[i] as number));
        worst = Math.max(worst, d);
        if (d) differs++;
      }
      if (differs) {
        mismatched++;
        console.warn(
          `eviction: round ${round} "${text.slice(0, 4)}…" ${differs} values differ, ${a.instances.dropped} dropped, ${small.stats.evictions} evictions so far`,
        );
      }
    }
  const result = {
    evictions: small.stats.evictions,
    resets: small.stats.resets,
    pages: small.pages.length,
    bytes: small.bytes,
    accounted: account.used,
    peak: account.peak,
    ceiling: account.ceiling,
    mismatched,
    worst,
    dropped,
  };
  smallGpu.dispose();
  small.dispose();
  return { ...result, releasedAfterDispose: account.used };
}

const PARAGRAPH = "The quick brown fox jumps over the lazy dog. ".repeat(45);
const MIXED = "مرحبا بالعالم Hello שלום नमस्ते ".repeat(70);

async function benchLayout() {
  const results = [];
  for (const [name, text] of [
    ["latin", PARAGRAPH],
    ["mixed scripts", MIXED],
  ] as const) {
    const input: TextInput = {
      text,
      style: { font: regular("Noto Sans"), size: 32 },
      box: { mode: "fixed", width: 1800 },
    };
    await engine.prepare(input);
    for (let i = 0; i < 20; i++) engine.layout({ ...input, text: text + String(i) });
    const glyphs = engine.layout(input).glyphs.length;
    const stat = (f: (i: number) => void, runs: number) => {
      const t: number[] = [];
      for (let i = 0; i < runs; i++) {
        const a = performance.now();
        f(i);
        t.push(performance.now() - a);
      }
      t.sort((a, b) => a - b);
      return {
        median: t[Math.floor(runs / 2)] as number,
        p95: t[Math.floor(runs * 0.95)] as number,
      };
    };
    // Cold: the text changes every run, so nothing is in the shaping cache.
    const cold = stat((i) => engine.layout({ ...input, text: `${i} ${text}` }), 60);
    // Warm: the same text at a new width (a resize or a box edit: shaping is cached).
    const warm = stat(
      (i) => engine.layout({ ...input, box: { mode: "fixed", width: 1700 + (i % 7) * 20 } }),
      60,
    );
    results.push({ name, glyphs, lines: engine.layout(input).lines.length, cold, warm });
  }
  return results;
}

const COPY_VERTEX = `in vec3 position; out vec2 vUv; void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }`;
const COPY_FRAGMENT = `precision highp float; uniform sampler2D tImage; in vec2 vUv; out vec4 o; void main() { o = texture(tImage, vUv); }`;

/** Every glyph of a 2,000-glyph paragraph animates (position, rotation, scale, opacity, colour) for `frames` frames. */
async function benchAnimate(frames: number, mode: AtlasMode) {
  const input: TextInput = {
    text: PARAGRAPH,
    style: { font: regular("Noto Sans"), size: 30 },
    box: { mode: "fixed", width: 1840 },
  };
  await engine.prepare(input);
  const layout = engine.layout(input);
  const { atlas, gpu } = atlases[mode];
  atlas.beginFrame();
  const instances = new GlyphInstances(layout, atlas);
  const target = new THREE.WebGLRenderTarget(1920, 1080, {
    type: THREE.HalfFloatType,
    depthBuffer: false,
  });
  target.texture.colorSpace = THREE.NoColorSpace;
  const copy = new THREE.Mesh(
    new THREE.BufferGeometry().setAttribute(
      "position",
      new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3),
    ),
    new THREE.RawShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: COPY_VERTEX,
      fragmentShader: COPY_FRAGMENT,
      uniforms: { tImage: { value: target.texture } },
      depthTest: false,
      depthWrite: false,
    }),
  );
  copy.frustumCulled = false;
  const copyScene = new THREE.Scene().add(copy);
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const gl = renderer.getContext() as WebGL2RenderingContext;
  const timer = gl.getExtension("EXT_disjoint_timer_query_webgl2") as {
    TIME_ELAPSED_EXT: number;
    GPU_DISJOINT_EXT: number;
  } | null;
  const pending: WebGLQuery[] = [];
  const gpuMs: number[] = [];
  const poll = () => {
    while (
      pending.length &&
      gl.getQueryParameter(pending[0] as WebGLQuery, gl.QUERY_RESULT_AVAILABLE)
    ) {
      const q = pending.shift() as WebGLQuery;
      if (
        !gl.getParameter(
          (timer as { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number }).GPU_DISJOINT_EXT,
        )
      )
        gpuMs.push(gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6);
      gl.deleteQuery(q);
    }
  };
  const animateMs: number[] = [];
  const drawMs: number[] = [];
  const stamps: number[] = [];
  const n = instances.count;
  const view = new THREE.Matrix3().makeTranslation(40, 60);
  await new Promise<void>((resolve) => {
    let frame = 0;
    const tick = (now: number) => {
      stamps.push(now);
      // Animation is a pure function of the frame's time.
      const t = frame / 60;
      const a0 = performance.now();
      for (let i = 0; i < n; i++) {
        const phase = t * 3 + i * 0.11;
        instances.setTransform(
          i,
          4 * Math.sin(phase * 0.7),
          10 * Math.sin(phase),
          0.35 * Math.sin(phase * 1.3),
          1 + 0.25 * Math.sin(phase * 0.9),
        );
        instances.setOpacity(i, 0.55 + 0.45 * Math.sin(phase * 0.5));
        const hue = (i * 0.013 + t * 0.2) % 1;
        instances.setColour(
          i,
          0.5 + 0.5 * Math.cos(6.283 * hue),
          0.5 + 0.5 * Math.cos(6.283 * (hue + 0.33)),
          0.5 + 0.5 * Math.cos(6.283 * (hue + 0.67)),
        );
      }
      const a1 = performance.now();
      atlas.beginFrame();
      let q: WebGLQuery | null = null;
      if (timer) {
        q = gl.createQuery() as WebGLQuery;
        gl.beginQuery(timer.TIME_ELAPSED_EXT, q);
      }
      renderer.setRenderTarget(target);
      renderer.setClearColor(0x000000, 0);
      renderer.clear();
      gpu.draw(renderer, target, instances, { view });
      if (timer && q) {
        gl.endQuery(timer.TIME_ELAPSED_EXT);
        pending.push(q);
      }
      renderer.setRenderTarget(null);
      renderer.setClearColor(0x101012, 1);
      renderer.clear();
      renderer.render(copyScene, camera);
      const a2 = performance.now();
      animateMs.push(a1 - a0);
      drawMs.push(a2 - a1);
      if (timer) poll();
      frame++;
      if (frame < frames) requestAnimationFrame(tick);
      else resolve();
    };
    requestAnimationFrame(tick);
  });
  // Let the last queries land.
  for (let k = 0; k < 30 && pending.length; k++) {
    await new Promise((r) => requestAnimationFrame(r));
    poll();
  }
  const intervals = stamps.slice(1).map((s, i) => s - (stamps[i] as number));
  const pct = (a: number[], p: number) => {
    const s = [...a].sort((x, y) => x - y);
    return s.length ? (s[Math.min(s.length - 1, Math.floor(s.length * p))] as number) : NaN;
  };
  target.dispose();
  return {
    mode,
    glyphs: instances.count,
    frames,
    fps:
      (intervals.length * 1000) / ((stamps[stamps.length - 1] as number) - (stamps[0] as number)),
    intervalMedian: pct(intervals, 0.5),
    intervalP99: pct(intervals, 0.99),
    over20ms: intervals.filter((x) => x > 20).length,
    animateMedian: pct(animateMs, 0.5),
    animateP95: pct(animateMs, 0.95),
    drawMedian: pct(drawMs, 0.5),
    drawP95: pct(drawMs, 0.95),
    gpuMedian: pct(gpuMs, 0.5),
    gpuP95: pct(gpuMs, 0.95),
    gpuSamples: gpuMs.length,
    timerQuery: !!timer,
  };
}

function gpuName(): string {
  const gl = renderer.getContext();
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  return info
    ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL))
    : String(gl.getParameter(gl.RENDERER));
}

declare global {
  interface Window {
    textReady?: boolean;
    textError?: string;
    textLab: unknown;
  }
}

window.textLab = {
  gpu: gpuName,
  cases: () => CASES.map((c) => c.id),
  compare: compareCase,
  atlasQuality,
  eviction,
  benchLayout,
  benchAnimate,
  fontIds: () => Object.keys(FILES).map((f) => fontKeyId(regular(f))),
};

ready().then(
  () => (window.textReady = true),
  (error: unknown) => (window.textError = String(error)),
);
