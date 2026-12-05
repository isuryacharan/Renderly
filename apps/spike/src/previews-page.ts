// Library previews (owner's request of 2026-11-30): each item of the app's own packs and of the
// example packs rendered over the preview footage (packs/previews/footage) by the real compositor
// and pack runtime (StillRenderer, as golden frames and export use), as a short looping WebM and a
// still WebP. Driven by `scripts/make-pack-previews.mjs`, which writes the files into
// packs/previews/items/ for the pack catalogue to list, and by `renderly-pack preview`
// (packages/cli), which sends an author's pack in through `add`. Both share packages/cli's
// `previews.ts`.
//
// - Effects: 2.5 s of a clip with the item at its defaults, timed by the clip (they animate).
// - Transitions: 0.5 s of one clip, the item over 1.5 s into a second clip, 0.5 s of it.
// - Filters (LUT packs, .cube only): 2.5 s of a clip through the LUT at its starting intensity.
// - Caption styles (S4.8): 2.5 s of a clip with a caption of eight timed words (one emphasised)
//   in the style, drawn in Noto Sans from .cache/fonts (the golden page's font; the style's own
//   family is not on this page), the same way as golden-captions.ts.
// Footage is chosen by the item's place in its pack, so a regenerated preview looks the same.

import { flicksPerFrame, type EffectUse, type TransitionUse } from "@renderly/core";
import {
  effectDataKey,
  loadEffectPack,
  loadTransitionPack,
  parseCube,
  type LutData,
  StillRenderer,
  toTransform,
  type CutPair,
  type EffectItemData,
  type Image,
  type ReferenceLayer,
} from "@renderly/engine";
import { loadPackFromFiles, type TransitionItem } from "@renderly/packs";
import type { CaptionStyleValue, GraphText } from "@renderly/core";
import {
  captionStyleFromItem,
  type CaptionStyleItemData,
  type TextFontData,
} from "@renderly/engine";
import { captionText, timedWords } from "./golden-captions";
import {
  ALL_FORMATS,
  BufferTarget,
  CanvasSink,
  CanvasSource,
  Input,
  Output,
  QUALITY_LOW,
  UrlSource,
  WebMOutputFormat,
} from "mediabunny";

const WIDTH = 320;
const HEIGHT = 180;
const STILL_WIDTH = 192;
const STILL_HEIGHT = 108;
const FPS = 24;
const RATE: [number, number] = [FPS, 1];
const FRAME = flicksPerFrame(RATE);
const SECONDS = 2.5;
const FRAMES = Math.round(SECONDS * FPS);
/** Transitions: frames of the outgoing clip before, of the transition, of the incoming after. */
const LEAD = Math.round(0.5 * FPS);
const WINDOW = FRAMES - 2 * LEAD;
/** A preview larger than this is made again at BITRATE bits a second (about 60 KB). */
const MAX_BYTES = 100 * 1024;
const BITRATE = 180_000;

// Pack files by URL, fetched as bytes: packs hold pictures (stickers, PNG LUTs), which `?raw`
// would read as text and spoil.
const BUILTIN = import.meta.glob("../../../packs/builtin/*/**/*", {
  query: "?url",
  import: "default",
  eager: true,
}) as Record<string, string>;
const EXAMPLES = import.meta.glob("../../../docs/packs/examples/*/**/*", {
  query: "?url",
  import: "default",
  eager: true,
}) as Record<string, string>;
const FOOTAGE = import.meta.glob("../../../packs/previews/footage/*.mp4", {
  query: "?url",
  import: "default",
  eager: true,
}) as Record<string, string>;

/** The packs under `root`, each a map of its files' bytes. */
async function packsIn(urls: Record<string, string>, root: RegExp) {
  const packs: Record<string, Record<string, Uint8Array>> = {};
  await Promise.all(
    Object.entries(urls).map(async ([path, url]) => {
      const m = root.exec(path);
      if (!m) return;
      const [, folder = "", file = ""] = m;
      const bytes = new Uint8Array(await (await fetch(url)).arrayBuffer());
      (packs[folder] ??= {})[file] = bytes;
    }),
  );
  return Object.values(packs);
}

interface Entry {
  data: EffectItemData;
  /** A filter item (a LUT pack): its table and starting intensity; `data` is unused. */
  filter?: { lut: LutData; intensity: number };
  /** A caption style: the caption it is shown on; `data` is unused. */
  caption?: GraphText;
  /** Its place in its pack. */
  index: number;
}

const items = new Map<string, Entry>();

type PackFileMap = Record<string, string | Uint8Array>;

/** Loads one pack's items (effects, transitions, .cube filters); the keys it added. */
async function addPack(files: PackFileMap, builtin: boolean): Promise<string[]> {
  const keys: string[] = [];
  const add = (list: EffectItemData[]) =>
    list.forEach((data, index) => {
      const key = effectDataKey(data);
      items.set(key, { data, index });
      keys.push(key);
    });
  const effects = await loadEffectPack(files, { builtin });
  if (effects.ok) add(effects.items);
  else throw new Error(effects.problems.join("; "));
  const transitions = await loadTransitionPack(files, { builtin });
  if (transitions.ok) add(transitions.items);
  // Filters (LUT packs): .cube tables only (a PNG LUT keeps its engine thumbnail).
  const pack = await loadPackFromFiles(files, { allowBuiltin: builtin });
  if (!pack.ok) return keys;
  const { id, version } = pack.pack.manifest;
  pack.pack.items.forEach((item, index) => {
    if (item.type !== "filter" || !/.cube$/i.test(item.lutFile)) return;
    const file = files[item.lutFile] ?? "";
    const parsed = parseCube(typeof file === "string" ? file : new TextDecoder().decode(file));
    if (!parsed.ok) return;
    const key = `${id}/${item.def.id}@${version}`;
    const data = { pack: id, version, hash: "", item: item.def, passFiles: [], shaders: {} };
    items.set(key, {
      data: data as unknown as EffectItemData,
      filter: { lut: parsed.lut, intensity: item.def.intensity },
      index,
    });
    keys.push(key);
  });
  // Caption styles (S4.8).
  pack.pack.items.forEach((item, index) => {
    if (item.type !== "captionStyle") return;
    const def = item.def as CaptionStyleItemData & { id: string };
    const style: CaptionStyleValue = captionStyleFromItem(def);
    const key = `${id}/${def.id}@${version}`;
    const data = { pack: id, version, hash: "", item: def, kind: "captionStyle" };
    items.set(key, { data: data as unknown as EffectItemData, caption: captionOf(style), index });
    keys.push(key);
  });
  return keys;
}

const CAPTION_WORDS = ["Every", "word", "is", "timed", "to", "the", "spoken", "voice."];
const captionOf = (style: CaptionStyleValue) =>
  captionText(timedWords(CAPTION_WORDS, 0.3, 0.27, [6]), style);

/** Noto Sans for caption previews; null when .cache/fonts has no copy. */
let captionFonts: Promise<TextFontData[] | null> | null = null;
function previewFonts(): Promise<TextFontData[] | null> {
  captionFonts ??= fetch("/__text-fonts/NotoSans.ttf").then(async (response) =>
    response.ok
      ? [
          {
            key: { family: "Noto Sans", weight: 400, italic: false },
            files: [{ subset: "", bytes: new Uint8Array(await response.arrayBuffer()) }],
          },
        ]
      : null,
  );
  return captionFonts;
}

/** A pack sent by the pack tooling (`renderly-pack preview`): its files as base64. */
async function addFromTool(files: Record<string, string>, builtin = false): Promise<string[]> {
  const bytes: PackFileMap = {};
  for (const [path, data] of Object.entries(files))
    bytes[path] = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  return addPack(bytes, builtin);
}

async function loadItems(): Promise<void> {
  const sources = [
    ...(await packsIn(BUILTIN, /packs\/builtin\/([^/]+)\/(.+)$/)).map((files) => ({
      files,
      builtin: true,
    })),
    ...(await packsIn(EXAMPLES, /docs\/packs\/examples\/([^/]+)\/(.+)$/)).map((files) => ({
      files,
      builtin: false,
    })),
  ];
  for (const { files, builtin } of sources) await addPack(files, builtin);
}

/** The footage clips, in name order, each decoded once into pictures at the preview size. */
const footage: Image[][] = [];

async function loadFootage(): Promise<void> {
  const canvas = new OffscreenCanvas(WIDTH, HEIGHT);
  const g = canvas.getContext("2d", { willReadFrequently: true });
  if (!g) throw new Error("No 2D canvas");
  for (const url of Object.keys(FOOTAGE)
    .sort()
    .map((k) => FOOTAGE[k] as string)) {
    const input = new Input({ source: new UrlSource(url), formats: ALL_FORMATS });
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error(`${url} has no video`);
    const sink = new CanvasSink(track, { width: WIDTH, height: HEIGHT, fit: "cover" });
    const pictures: Image[] = [];
    for (let i = 0; i < FRAMES; i++) {
      const wrapped = await sink.getCanvas(i / FPS + 0.001);
      if (!wrapped) throw new Error(`${url} is shorter than ${SECONDS} s`);
      g.drawImage(wrapped.canvas, 0, 0, WIDTH, HEIGHT);
      const rgba = g.getImageData(0, 0, WIDTH, HEIGHT).data;
      const data = new Float32Array(rgba.length);
      for (let j = 0; j < rgba.length; j++) data[j] = (rgba[j] ?? 0) / 255; // opaque: premultiplied
      pictures.push({ width: WIDTH, height: HEIGHT, data });
    }
    input.dispose();
    footage.push(pictures);
  }
}

/** The id a filter's table goes by in its preview. */
const FILTER_LUT = "preview-lut";

const plain = (image: Image): ReferenceLayer => ({ image, transform: toTransform({}) });

/** The layers of frame `i` of an item's preview. */
function frameLayers(entry: Entry, i: number): ReferenceLayer[] {
  const { data, index } = entry;
  const a = footage[index % footage.length] as Image[];
  if (entry.caption)
    return [
      plain(a[i] as Image),
      {
        image: a[i] as Image,
        transform: toTransform({}),
        text: { text: entry.caption, time: i * FRAME, scene: null },
      },
    ];
  if (entry.filter)
    return [
      {
        image: a[i] as Image,
        transform: toTransform({ lut: FILTER_LUT, lutIntensity: entry.filter.intensity }),
        lut: entry.filter.lut,
      },
    ];
  if (data.kind !== "transition") {
    const use: EffectUse = {
      id: "preview".padEnd(16, "0"),
      pack: data.pack,
      item: data.item.id,
      version: data.version,
      hash: data.hash,
      params: {},
      seed: 0x5eed,
      rate: RATE,
    };
    return [
      { image: a[i] as Image, transform: toTransform({ effects: [use] }), clipTime: i * FRAME },
    ];
  }
  const b = footage[(index + 2) % footage.length] as Image[];
  if (i < LEAD) return [plain(a[i] as Image)];
  if (i > LEAD + WINDOW) return [plain(b[i] as Image)];
  const item = data.item as TransitionItem;
  const use: TransitionUse = {
    pack: data.pack,
    item: item.id,
    version: data.version,
    hash: data.hash,
    params: {},
    easing: item.easing,
    overlap: true,
    seed: 0x7a11e5,
    rate: RATE,
  };
  const pair: CutPair = { layer: 0, start: 0, at: WINDOW * FRAME, end: WINDOW * FRAME, use };
  return [
    {
      ...plain(a[i] as Image),
      transition: { to: plain(b[i] as Image), pair, t: (i - LEAD) * FRAME },
    },
  ];
}

/** Rows bottom first (GL) into a 2D canvas. */
function paint(target: OffscreenCanvas, pixels: Uint8Array): void {
  const g = target.getContext("2d");
  if (!g) throw new Error("No 2D canvas");
  const image = g.createImageData(WIDTH, HEIGHT);
  const stride = WIDTH * 4;
  for (let y = 0; y < HEIGHT; y++)
    image.data.set(pixels.subarray((HEIGHT - 1 - y) * stride, (HEIGHT - y) * stride), y * stride);
  g.putImageData(image, 0, 0);
}

async function base64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

async function render(key: string): Promise<{ webm: string; webp: string; errors: string[] }> {
  // VP9 at mediabunny's low quality target: 10-50 KB for most items. Noisy ones (grain, glyphs)
  // can take several times that, so past MAX_BYTES the preview is made again at a fixed bitrate.
  const first = await encode(key, QUALITY_LOW);
  const result = first.webm.size > MAX_BYTES ? await encode(key, BITRATE) : first;
  return {
    webm: await base64(result.webm),
    webp: await base64(result.webp),
    errors: result.errors,
  };
}

async function encode(
  key: string,
  bitrate: number | typeof QUALITY_LOW,
): Promise<{ webm: Blob; webp: Blob; errors: string[] }> {
  const entry = items.get(key);
  if (!entry) throw new Error(`No item ${key}`);
  const errors: string[] = [];
  const fonts = entry.caption ? await previewFonts() : null;
  if (entry.caption && !fonts) throw new Error(`${key}: .cache/fonts has no NotoSans.ttf`);
  const still = new StillRenderer(new OffscreenCanvas(WIDTH, HEIGHT), WIDTH, HEIGHT, {
    effects: entry.filter || entry.caption ? [] : [entry.data],
    onEffectError: (_key, message) => errors.push(message),
    ...(fonts ? { fonts } : {}),
  });
  const canvas = new OffscreenCanvas(WIDTH, HEIGHT);
  const output = new Output({ format: new WebMOutputFormat(), target: new BufferTarget() });
  const source = new CanvasSource(canvas, { codec: "vp9", bitrate, keyFrameInterval: SECONDS });
  output.addVideoTrack(source, { frameRate: FPS });
  await output.start();
  // The still: mid-clip for an effect, 40% into a transition (half way, a dip is all black).
  const middle =
    entry.data.kind === "transition" ? LEAD + Math.round(WINDOW * 0.4) : Math.round(FRAMES / 2);
  let webp: Blob | null = null;
  try {
    await still.compositor.effectsReady();
    if (entry.caption)
      await still.ready(Array.from({ length: FRAMES }, (_, i) => frameLayers(entry, i)));
    for (let i = 0; i < FRAMES; i++) {
      paint(canvas, still.render(frameLayers(entry, i)));
      await source.add(i / FPS, 1 / FPS);
      if (i === middle) {
        const small = new OffscreenCanvas(STILL_WIDTH, STILL_HEIGHT);
        const g = small.getContext("2d");
        if (!g) throw new Error("No 2D canvas");
        g.imageSmoothingQuality = "high";
        g.drawImage(canvas, 0, 0, STILL_WIDTH, STILL_HEIGHT);
        webp = await small.convertToBlob({ type: "image/webp", quality: 0.85 });
      }
    }
    await output.finalize();
  } finally {
    still.dispose();
  }
  const buffer = (output.target as BufferTarget).buffer;
  if (!buffer || !webp) throw new Error(`${key}: nothing was written`);
  return { webm: new Blob([buffer], { type: "video/webm" }), webp, errors };
}

// ---- registry checks (S3.7) ----
// The pack registry's pull-request checks that need a browser, run by `renderly-pack check` on the
// same footage and renderer as the previews:
// - the shaders compile (the runtime's own compile-and-link, as the editor does);
// - determinism: frame N rendered by a fresh renderer equals frame N after rendering frames 0 to
//   N in turn with one renderer, byte for byte (AGENTS rule 4);
// - transitions: progress 0 renders the outgoing clip and progress 1 the incoming one (within one
//   8-bit step, as the golden frames allow);
// - frame time at 1920×1080: the median time of a frame with the item less the median without
//   it, read back each time so the GPU has finished; only on a real GPU (a software renderer
//   reports "skipped: no GPU", never a pass).

export interface ItemCheck {
  key: string;
  kind: string;
  /** Compile or runtime errors (the item is skipped by the engine when there are any). */
  errors: string[];
  determinism: { frame: number; identical: boolean; differing: number; largest: number } | null;
  endpoints: { start: number; end: number } | null;
  frameTime: { ms: number; renderer: string } | { skipped: string } | null;
}

/** Bytes that differ and the largest difference, between two 8-bit pictures. */
function compare(x: Uint8Array, y: Uint8Array): { differing: number; largest: number } {
  let differing = 0;
  let largest = 0;
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = Math.abs((x[i] ?? 0) - (y[i] ?? 0));
    if (d > 0) differing++;
    if (d > largest) largest = d;
  }
  return { differing, largest };
}

/** The GL renderer's name, or null when it is a software one (no GPU to time on). */
function gpuName(still: StillRenderer): string | null {
  const gl = still.renderer.getContext();
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  const name = String(
    info ? gl.getParameter(info.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER),
  );
  return /swiftshader|llvmpipe|software|basic render/i.test(name) ? null : name;
}

const median = (list: number[]) => {
  const sorted = [...list].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)] ?? 0;
};

async function checkItem(key: string, timeFrames = true): Promise<ItemCheck> {
  const entry = items.get(key);
  if (!entry) throw new Error(`No item ${key}`);
  const kind: string = entry.filter ? "filter" : (entry.data.kind ?? "effect");
  // Caption styles are checked by the golden page's determinism cases, not here.
  if (entry.caption)
    return { key, kind, errors: [], determinism: null, endpoints: null, frameTime: null };
  const errors: string[] = [];
  const make = (width = WIDTH, height = HEIGHT) =>
    new StillRenderer(new OffscreenCanvas(width, height), width, height, {
      effects: entry.filter ? [] : [entry.data],
      onEffectError: (_key, message) => {
        if (!errors.includes(message)) errors.push(message);
      },
    });
  const transition = kind === "transition";
  // An odd frame inside the clip (inside the transition's window for a transition).
  const n = transition ? LEAD + Math.floor(WINDOW / 2) + 1 : 13;

  const cold = make();
  let alone: Uint8Array;
  try {
    await cold.compositor.effectsReady();
    alone = cold.render(frameLayers(entry, n));
  } finally {
    cold.dispose();
  }
  const played = make();
  let last: Uint8Array = new Uint8Array();
  let start: Uint8Array | null = null;
  let end: Uint8Array | null = null;
  try {
    await played.compositor.effectsReady();
    for (let i = 0; i <= n; i++) last = played.render(frameLayers(entry, i));
    if (transition) {
      start = played.render(frameLayers(entry, LEAD));
      end = played.render(frameLayers(entry, LEAD + WINDOW));
    }
  } finally {
    played.dispose();
  }
  const diff = compare(alone, last);
  const result: ItemCheck = {
    key,
    kind,
    errors,
    determinism: { frame: n, identical: diff.differing === 0, ...diff },
    endpoints: null,
    frameTime: null,
  };
  if (transition && start && end) {
    const plainRenderer = make();
    try {
      const a = footage[entry.index % footage.length] as Image[];
      const b = footage[(entry.index + 2) % footage.length] as Image[];
      const from = plainRenderer.render([plain(a[LEAD] as Image)]);
      const to = plainRenderer.render([plain(b[LEAD + WINDOW] as Image)]);
      result.endpoints = { start: compare(start, from).largest, end: compare(end, to).largest };
    } finally {
      plainRenderer.dispose();
    }
  }
  if (!timeFrames || entry.filter || errors.length > 0) return result;

  const big = make(1920, 1080);
  try {
    const name = gpuName(big);
    if (!name) {
      result.frameTime = { skipped: "no GPU (software renderer)" };
      return result;
    }
    await big.compositor.effectsReady();
    const at = transition ? LEAD + Math.floor(WINDOW / 2) : Math.round(FRAMES / 2);
    const a = footage[entry.index % footage.length] as Image[];
    const without = () => [plain(a[at] as Image)];
    const time = (layers: () => ReferenceLayer[]) => {
      const samples: number[] = [];
      for (let i = 0; i < 25; i++) {
        const started = performance.now();
        big.render(layers());
        if (i >= 5) samples.push(performance.now() - started); // the first ones warm up
      }
      return median(samples);
    };
    const base = time(without);
    const withItem = time(() => frameLayers(entry, at));
    result.frameTime = { ms: Math.max(0, withItem - base), renderer: name };
  } finally {
    big.dispose();
  }
  return result;
}

declare global {
  interface Window {
    renderlyPreviews?: {
      /** The registry's browser checks for one item (S3.7). */
      check(key: string, timeFrames?: boolean): Promise<ItemCheck>;
      keys(): string[];
      /** Adds a pack sent by `renderly-pack preview` (files as base64); its items' keys. */
      add(files: Record<string, string>, builtin?: boolean): Promise<string[]>;
      render(key: string): Promise<{ webm: string; webp: string; errors: string[] }>;
    };
    previewsError?: string;
  }
}

try {
  await loadItems();
  await loadFootage();
  window.renderlyPreviews = {
    keys: () => [...items.keys()],
    add: addFromTool,
    render,
    check: checkItem,
  };
} catch (error) {
  window.previewsError = error instanceof Error ? error.message : String(error);
}
