// Scopes (S6.4): histogram, waveform, RGB parade and vectorscope of the composited frame.
//
// The GPU computes them in the render worker (scopes-gpu.ts); this file holds what both sides
// agree on, and a CPU reference the tests compare the GPU with. Everything here is pure.
//
// - The frame is sampled on a grid of at most COLUMNS_MAX × ROWS_MAX points (`sampleGrid`):
//   column i reads texel floor((i + 0.5) × width / columns), row j likewise. Small frames are read
//   whole. Values are the frame's own (display space, as graded), clamped to 0..1.
// - Levels are 8-bit code values: level = floor(v × 255 + 0.5), 0..255.
// - Luma is BT.709 on the encoded values: Y' = 0.2126 R' + 0.7152 G' + 0.0722 B'.
// - Histogram: 256 bins of R, G, B and Y' (four channels).
// - Waveform: per sample column, 256 levels of R, G, B and Y' (the parade is the R, G and B
//   channels side by side, the waveform the Y' channel).
// - Vectorscope: BT.709 Cb (x) and Cr (y), each -0.5..0.5, on a 256 × 256 grid:
//   bin = floor(c × 256 + 128.5), clamped to 0..255, so bin 128 is centred on 0 and greys stay in
//   it whatever the rounding. Red sits up and to the left, as is usual.
//
// Counts are floats in the GPU's targets; with 32-bit float blending they are exact integers.

/**
 * Columns give the waveform its detail; rows only how dense its traces are, and every sample adds
 * a blend to the GPU's work (all of them to one bin on a flat picture), so rows are fewer.
 */
export const COLUMNS_MAX = 384;
export const ROWS_MAX = 192;
export const LEVELS = 256;
export const VECTOR_SIZE = 256;

export const LUMA = [0.2126, 0.7152, 0.0722] as const;
/** Cb = (B' − Y') / CB_SCALE, Cr = (R' − Y') / CR_SCALE (BT.709). */
export const CB_SCALE = 1.8556;
export const CR_SCALE = 1.5748;

export type ScopeKind = "histogram" | "waveform" | "parade" | "vectorscope";
export const SCOPE_KINDS: readonly ScopeKind[] = ["histogram", "waveform", "parade", "vectorscope"];

export interface SampleGrid {
  columns: number;
  rows: number;
}

/** The grid the frame is sampled on: the whole frame when small, else COLUMNS_MAX × ROWS_MAX. */
export function sampleGrid(width: number, height: number): SampleGrid {
  return {
    columns: Math.max(1, Math.min(width, COLUMNS_MAX)),
    rows: Math.max(1, Math.min(height, ROWS_MAX)),
  };
}

/**
 * The texel a grid index reads along one axis of `size` texels split into `count` samples:
 * floor((index + 0.5) × size / count), in integers so the shader gives the same answer.
 */
export const sampleTexel = (index: number, count: number, size: number): number =>
  Math.min(size - 1, Math.floor(((2 * index + 1) * size) / (2 * count)));

const f = Math.fround;
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** The 8-bit level of a value 0..1, as the shader computes it (32-bit floats). */
export const level = (v: number): number => Math.floor(f(f(clamp01(v) * 255) + 0.5));

export const luma = (r: number, g: number, b: number): number =>
  f(f(f(LUMA[0] * r) + f(LUMA[1] * g)) + f(LUMA[2] * b));

/** The vectorscope bin (x from Cb, y from Cr, y up) of a colour 0..1. */
export function vectorBin(r: number, g: number, b: number): [number, number] {
  const y = luma(r, g, b);
  const cb = f((b - y) / CB_SCALE);
  const cr = f((r - y) / CR_SCALE);
  const bin = (c: number) =>
    Math.min(VECTOR_SIZE - 1, Math.max(0, Math.floor(f(f(c * VECTOR_SIZE) + 128.5))));
  return [bin(cb), bin(cr)];
}

/** Where a colour 0..1 lands on the vectorscope, -0.5..0.5 each way (Cb right, Cr up). */
export function chroma(r: number, g: number, b: number): [number, number] {
  const y = LUMA[0] * r + LUMA[1] * g + LUMA[2] * b;
  return [(b - y) / CB_SCALE, (r - y) / CR_SCALE];
}

export interface ScopeCounts {
  grid: SampleGrid;
  /** 256 × 4: bin-major, channels R, G, B, Y'. */
  histogram: Float32Array;
  /** columns × 256 × 4: index (level × columns + column) × 4 + channel; R, G, B, Y'. */
  waveform: Float32Array;
  /** 256 × 256: index cr × 256 + cb. */
  vectorscope: Float32Array;
}

/**
 * The scopes of a picture on the CPU: `pixels` is RGBA with rows bottom first (as the GPU reads
 * them), values 0..1 (anything else is clamped), `width` × `height`.
 */
export function scopesReference(
  pixels: ArrayLike<number>,
  width: number,
  height: number,
): ScopeCounts {
  const grid = sampleGrid(width, height);
  const histogram = new Float32Array(LEVELS * 4);
  const waveform = new Float32Array(grid.columns * LEVELS * 4);
  const vectorscope = new Float32Array(VECTOR_SIZE * VECTOR_SIZE);
  for (let j = 0; j < grid.rows; j++) {
    const ty = sampleTexel(j, grid.rows, height);
    for (let i = 0; i < grid.columns; i++) {
      const tx = sampleTexel(i, grid.columns, width);
      const at = (ty * width + tx) * 4;
      const r = clamp01(f(pixels[at] ?? 0));
      const g = clamp01(f(pixels[at + 1] ?? 0));
      const b = clamp01(f(pixels[at + 2] ?? 0));
      const values = [r, g, b, luma(r, g, b)];
      for (let c = 0; c < 4; c++) {
        const l = level(values[c] as number);
        histogram[l * 4 + c] = (histogram[l * 4 + c] ?? 0) + 1;
        const w = (l * grid.columns + i) * 4 + c;
        waveform[w] = (waveform[w] ?? 0) + 1;
      }
      const [x, y] = vectorBin(r, g, b);
      vectorscope[y * VECTOR_SIZE + x] = (vectorscope[y * VECTOR_SIZE + x] ?? 0) + 1;
    }
  }
  return { grid, histogram, waveform, vectorscope };
}

/**
 * The vectorscope's targets: the six primary and secondary colours at 75% and 100%, where they
 * land (-0.5..0.5, Cb right, Cr up), and the skin tone line's direction (the angle of a typical
 * skin colour), for the graticule.
 */
export const VECTOR_TARGETS: readonly { name: string; rgb: [number, number, number] }[] = [
  { name: "R", rgb: [1, 0, 0] },
  { name: "Mg", rgb: [1, 0, 1] },
  { name: "B", rgb: [0, 0, 1] },
  { name: "Cy", rgb: [0, 1, 1] },
  { name: "G", rgb: [0, 1, 0] },
  { name: "Yl", rgb: [1, 1, 0] },
];

/**
 * The direction of the skin tone line, radians from the Cb axis towards Cr: 123°, the NTSC I axis
 * (33° past R − Y), where skin of any complexion lines up.
 */
export const SKIN_TONE_ANGLE = (123 * Math.PI) / 180;

/** Which scopes a frame's work needs: the waveform's counts serve the waveform, the parade and
 * the histogram (its columns summed). */
export function scopeTargets(kinds: readonly ScopeKind[]): {
  histogram: boolean;
  waveform: boolean;
  vectorscope: boolean;
} {
  return {
    histogram: kinds.includes("histogram"),
    waveform: kinds.includes("waveform") || kinds.includes("parade") || kinds.includes("histogram"),
    vectorscope: kinds.includes("vectorscope"),
  };
}

/** Columns of each channel's band in the parade image: three source columns sum into one. */
export const paradeBand = (columns: number): number => Math.ceil(columns / 3);

/**
 * A scope picture as the renderer sends it: how strongly each point shows (0..255), rows top
 * first, `stride` bytes a row (the width rounded up to 4). `colourScope` makes it a picture.
 */
export interface ScopeImage {
  width: number;
  height: number;
  stride: number;
  strength: Uint8Array;
}

/** One frame's scopes as the renderer sends them (only those asked for are present). */
export interface ScopeFrame {
  /** Counts of R, G, B and Y' per level (256 × 4), for the histogram, drawn by the panel. */
  histogram?: Float32Array;
  /** The waveform of Y' as a picture, levels top (255) to bottom (0). */
  waveform?: ScopeImage;
  /** R, G and B waveforms side by side. */
  parade?: ScopeImage;
  /** Cr up, Cb right. */
  vectorscope?: ScopeImage;
  /** The sample grid of this frame (samples per column = rows). */
  grid: SampleGrid;
}

/** Colours of the scope traces, from the design tokens (each [r, g, b] 0..255). */
export interface ScopeColours {
  trace: [number, number, number];
  red: [number, number, number];
  green: [number, number, number];
  blue: [number, number, number];
}

export interface ScopeSettings {
  /** The scopes on screen; none: the renderer does no scope work at all. */
  kinds: ScopeKind[];
}

/**
 * The scope pictures the GPU's display passes make from counts, worked out on the CPU (for the
 * golden check): waveform Y', parade R | G | B (three columns summed per band column) and
 * vectorscope, as strengths 0..255 with `stride` = width rounded up to 4.
 */
export function scopeStrengths(
  kind: Exclude<ScopeKind, "histogram">,
  counts: { grid: SampleGrid; waveform: Float32Array; vectorscope: Float32Array },
): ScopeImage {
  const { columns, rows } = counts.grid;
  const gain = traceGain(rows);
  const band = paradeBand(columns);
  const width = kind === "waveform" ? columns : kind === "parade" ? band * 3 : VECTOR_SIZE;
  const height = kind === "vectorscope" ? VECTOR_SIZE : LEVELS;
  const stride = Math.ceil(width / 4) * 4;
  const strength = new Uint8Array(stride * height);
  const scale = 1 / Math.log(1 + (columns * rows) / 64);
  const wave = (column: number, level: number, c: number) =>
    counts.waveform[(level * columns + column) * 4 + c] ?? 0;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      let v: number;
      if (kind === "waveform") v = 1 - Math.exp(-wave(x, 255 - y, 3) * gain);
      else if (kind === "parade") {
        const channel = Math.floor(x / band);
        let count = 0;
        for (let k = 0; k < 3; k++) {
          const column = (x % band) * 3 + k;
          if (column < columns) count += wave(column, 255 - y, channel);
        }
        v = 1 - Math.exp((-count * gain) / 3);
      } else {
        const count = counts.vectorscope[(255 - y) * VECTOR_SIZE + x] ?? 0;
        v = Math.min(1, Math.max(0, Math.log(1 + count) * scale));
      }
      strength[y * stride + x] = Math.round(v * 255);
    }
  return { width, height, stride, strength };
}

/** The colour a vectorscope bin stands for at mid luma, each channel 0..1. */
export function vectorHue(cb: number, cr: number): [number, number, number] {
  const x = (cb - 128) / 256;
  const y = (cr - 128) / 256;
  const r = 0.5 + 1.5748 * y;
  const b = 0.5 + 1.8556 * x;
  const g = (0.5 - LUMA[0] * r - LUMA[2] * b) / LUMA[1];
  const c = (v: number) => Math.min(1, Math.max(0, v));
  return [c(r), c(g), c(b)];
}

const palettes = new Map<string, Uint8Array>();

/** The colour of every point of a scope picture (RGB, width × height), kept for the next call. */
function scopePalette(
  kind: Exclude<ScopeKind, "histogram">,
  width: number,
  height: number,
  colours: ScopeColours,
): Uint8Array {
  const key = `${kind} ${width} ${height} ${JSON.stringify(colours)}`;
  const kept = palettes.get(key);
  if (kept) return kept;
  const rgb = new Uint8Array(width * height * 3);
  const band = Math.ceil(width / 3);
  const bands = [colours.red, colours.green, colours.blue];
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      let colour: readonly number[] = colours.trace;
      if (kind === "parade") colour = bands[Math.min(2, Math.floor(x / band))] ?? colours.trace;
      else if (kind === "vectorscope")
        colour = vectorHue(x, height - 1 - y).map(
          (h, i) => (colours.trace[i] ?? 0) * 0.4 + h * 255 * 0.6,
        );
      rgb.set(colour.map(Math.round), (y * width + x) * 3);
    }
  // One per scope on screen; a new size or theme of colours replaces them.
  if (palettes.size >= 8) palettes.clear();
  palettes.set(key, rgb);
  return rgb;
}

/**
 * Colours a scope picture into `out` (straight RGBA, width × height): the waveform in the trace
 * colour, the parade's three bands in red, green and blue, the vectorscope in the colour of each
 * bin mixed 60% with the trace so every hit shows. The strength is the alpha.
 */
export function colourScope(
  kind: Exclude<ScopeKind, "histogram">,
  image: ScopeImage,
  colours: ScopeColours,
  out: Uint8ClampedArray = new Uint8ClampedArray(image.width * image.height * 4),
): Uint8ClampedArray {
  const { width, height, stride, strength } = image;
  const rgb = scopePalette(kind, width, height, colours);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      out[i * 4] = rgb[i * 3] ?? 0;
      out[i * 4 + 1] = rgb[i * 3 + 1] ?? 0;
      out[i * 4 + 2] = rgb[i * 3 + 2] ?? 0;
      out[i * 4 + 3] = strength[y * stride + x] ?? 0;
    }
  return out;
}

/**
 * How bright a bin with `count` hits is drawn, 0..1: 1 − e^(−count × gain). `perBin` is the
 * count a bin would get if the samples spread evenly over it; gain makes a single hit in a sparse
 * column clearly visible and a dense area saturate.
 */
export function traceGain(samplesPerColumn: number): number {
  return 2.5 / Math.max(1, samplesPerColumn / LEVELS);
}
