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

const BUILTIN = import.meta.glob("../../../packs/builtin/*/**/*", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;
const EXAMPLES = import.meta.glob("../../../docs/packs/examples/*/**/*", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;
const FOOTAGE = import.meta.glob("../../../packs/previews/footage/*.mp4", {
  query: "?url",
  import: "default",
  eager: true,
}) as Record<string, string>;

function packsIn(files: Record<string, string>, root: RegExp) {
  const packs: Record<string, Record<string, string>> = {};
  for (const [path, text] of Object.entries(files)) {
    const m = root.exec(path);
    if (!m) continue;
    const [, folder = "", file = ""] = m;
    (packs[folder] ??= {})[file] = text;
  }
  return Object.values(packs);
}

interface Entry {
  data: EffectItemData;
  /** A filter item (a LUT pack): its table and starting intensity; `data` is unused. */
  filter?: { lut: LutData; intensity: number };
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
  return keys;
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
    ...packsIn(BUILTIN, /packs\/builtin\/([^/]+)\/(.+)$/).map((files) => ({
      files,
      builtin: true,
    })),
    ...packsIn(EXAMPLES, /docs\/packs\/examples\/([^/]+)\/(.+)$/).map((files) => ({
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
  const still = new StillRenderer(new OffscreenCanvas(WIDTH, HEIGHT), WIDTH, HEIGHT, {
    effects: entry.filter ? [] : [entry.data],
    onEffectError: (_key, message) => errors.push(message),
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

declare global {
  interface Window {
    renderlyPreviews?: {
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
  window.renderlyPreviews = { keys: () => [...items.keys()], add: addFromTool, render };
} catch (error) {
  window.previewsError = error instanceof Error ? error.message : String(error);
}
