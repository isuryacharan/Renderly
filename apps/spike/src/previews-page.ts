// Library previews (owner's request of 2026-11-30): each item of the app's own packs and of the
// example packs rendered over the preview footage (packs/previews/footage) by the real compositor
// and pack runtime (StillRenderer, as golden frames and export use), as a short looping WebM and a
// still WebP. Driven by `scripts/make-pack-previews.mjs`, which writes the files into
// packs/previews/items/ for the pack catalogue to list, and by `renderly-pack preview`
// (packages/cli), which sends an author's pack in through `add`. Both share packages/cli's
// `previews.ts`.
//
// - Effects: 2.5 s of a clip with the item at its defaults, timed by the clip (they animate).
// - Generators (S12.1): 2.5 s of the item drawn over a clip (one that covers the frame hides it).
// - Transitions: 0.5 s of one clip, the item over 1.5 s into a second clip, 0.5 s of it. The
//   app's scripted transitions (packs/scripted, R.5) too, run in QuickJS as the editor runs them;
//   they are not in the catalogue until scripted packs are offered (M7).
// - Filters (LUT packs, .cube only): 2.5 s of a clip through the LUT at its starting intensity.
// - Caption styles (S4.8): 2.5 s of a clip with a caption of eight timed words (one emphasised)
//   in the style, drawn in Noto Sans from .cache/fonts (the golden page's font; the style's own
//   family is not on this page), the same way as golden-captions.ts.
// - Text animations (S4.5): two lines over a clip, one Latin and one right to left ("Hello
//   there", then Arabic), in Noto Sans and Noto Sans Arabic from .cache/fonts: an in animation
//   from 0.25 s, an out animation ending at 2.25 s, a loop over the whole preview (two cycles).
// Footage is chosen by the item's place in its pack, so a regenerated preview looks the same.

import {
  flicksPerFrame,
  TextStyle,
  type EffectUse,
  type GraphText,
  type TransitionUse,
} from "@renderly/core";
import {
  effectDataKey,
  itemLayers,
  loadEffectPack,
  loadTransitionPack,
  parseCube,
  type LutData,
  standIn,
  StillRenderer,
  textItemsOf,
  toTransform,
  type TextFontData,
  type TextItemData,
  type CutPair,
  type EffectItemData,
  type Image,
  type ReferenceLayer,
} from "@renderly/engine";
import { loadPackFromFiles, type TransitionItem } from "@renderly/packs";
import { loadScriptedPack } from "@renderly/packs/scripted";
import { captionText, pageCaptionStyle, timedWords } from "./golden-captions";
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
const SCRIPTED = import.meta.glob("../../../packs/scripted/**/*", {
  query: "?raw",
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
  /** A caption style: the caption it is shown on (its item is `text`); `data` is unused. */
  caption?: GraphText;
  /** A text animation (S4.5): the item as the renderer is given it; `data` is unused. */
  text?: TextItemData;
  /** Its place in its pack. */
  index: number;
}

const items = new Map<string, Entry>();

type PackFileMap = Record<string, string | Uint8Array>;

/** Loads one pack's items (effects, generators, transitions, .cube filters); the keys it added. */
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
  // Text animations: any copy serves (the preview's texts pin none).
  const texts = textItemsOf(pack.pack, "");
  pack.pack.items.forEach((item, index) => {
    if (item.type !== "textAnimation") return;
    const key = `${id}/${item.def.id}@${version}`;
    const text = texts[key];
    if (!text) return;
    const data = { pack: id, version, hash: "", item: item.def, passFiles: [], shaders: {} };
    items.set(key, { data: data as unknown as EffectItemData, text, index });
    keys.push(key);
  });
  // Caption styles (S4.8): eight timed words, one emphasised, in the style (the emphasis's own
  // font left out: the page has the Noto fonts only, as in golden-captions.ts).
  pack.pack.items.forEach((item, index) => {
    if (item.type !== "captionStyle") return;
    const key = `${id}/${item.def.id}@${version}`;
    const style = pageCaptionStyle(key, item.def);
    const data = { pack: id, version, hash: "", item: item.def, passFiles: [], shaders: {} };
    const caption = captionText(timedWords(CAPTION_WORDS, 0.3, 0.27, [6]), style);
    items.set(key, { data: data as unknown as EffectItemData, text: style.item, caption, index });
    keys.push(key);
  });
  return keys;
}

const CAPTION_WORDS = ["Every", "word", "is", "timed", "to", "the", "spoken", "voice."];

/** The fonts text previews are drawn in (none when .cache/fonts is missing). */
let textFonts: TextFontData[] = [];

async function loadTextFonts(): Promise<void> {
  const files = { "Noto Sans": "NotoSans.ttf", "Noto Sans Arabic": "NotoSansArabic.ttf" };
  const list: TextFontData[] = [];
  for (const [family, file] of Object.entries(files)) {
    const response = await fetch(`/__text-fonts/${file}`);
    if (!response.ok) return;
    const bytes = new Uint8Array(await response.arrayBuffer());
    list.push({ key: { family, weight: 400, italic: false }, files: [{ subset: "", bytes }] });
  }
  textFonts = list;
}

const SECOND = flicksPerFrame([1, 1]);
/** Frames before an in animation's text starts. */
const TEXT_LEAD = Math.round(0.25 * FPS);

/** A text preview's text: two lines, the second right to left, the item in its slot. */
function previewText(entry: Entry): GraphText {
  const def = (entry.text as TextItemData).def as { id: string; kind: "in" | "out" | "loop" };
  const seconds = def.kind === "loop" ? SECONDS / 2 : 1;
  const duration = def.kind === "loop" ? FRAMES * FRAME : (FRAMES - TEXT_LEAD) * FRAME;
  return {
    content: "Hello there\nمرحبا بالعالم",
    style: TextStyle.parse({ font: { family: "Noto Sans" }, size: 150 }),
    runs: [],
    boxMode: "auto",
    width: 1200,
    duration,
    animation: {
      [def.kind]: {
        duration: Math.round(seconds * SECOND),
        pack: entry.data.pack,
        item: def.id,
        version: entry.data.version,
      },
    },
  };
}

/** The clip time of a text preview's text at frame `i`, or null before it starts. */
function textTime(entry: Entry, i: number): number | null {
  const kind = ((entry.text as TextItemData).def as { kind: string }).kind;
  if (kind === "in") return i < TEXT_LEAD ? null : (i - TEXT_LEAD) * FRAME;
  if (kind === "out") return i * FRAME < previewText(entry).duration ? i * FRAME : null;
  return i * FRAME;
}

/** A renderer for an item's preview and checks, given what the item needs. */
function rendererFor(
  entry: Entry,
  width: number,
  height: number,
  onEffectError: (key: string, message: string) => void,
): StillRenderer {
  return new StillRenderer(new OffscreenCanvas(width, height), width, height, {
    effects: entry.filter || entry.text ? [] : [entry.data],
    ...(entry.text
      ? { fonts: textFonts, textItems: { [effectDataKey(entry.data)]: entry.text } }
      : {}),
    onEffectError,
  });
}

/** Waits until `still` can draw every frame of the item's preview. */
async function readyFor(still: StillRenderer, entry: Entry): Promise<void> {
  if (!entry.text) return still.compositor.effectsReady();
  if (textFonts.length === 0) throw new Error("text previews need the fonts in .cache/fonts");
  await still.ready(Array.from({ length: FRAMES }, (_, i) => frameLayers(entry, i)));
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
  const scripted = loadScriptedPack(
    Object.fromEntries(
      Object.entries(SCRIPTED).map(([path, text]) => [
        path.replace("../../../packs/scripted/", ""),
        text,
      ]),
    ),
  );
  if (!scripted.ok) throw new Error(`builtin.scripted: ${scripted.problems.join("; ")}`);
  scripted.items.forEach((item, index) => {
    // The engine takes a scripted item where it takes an effect item (PackItemData).
    const data = item as unknown as EffectItemData;
    items.set(effectDataKey(data), { data, index });
  });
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

/** For an effect that reads the person mask: frame `i` with a drawn figure in it, and its mask. */
function personFor(entry: Entry, i: number): ReturnType<typeof standIn> | null {
  const inputs = (entry.data.item as { inputs?: readonly string[] }).inputs ?? [];
  if (!inputs.includes("personMask")) return null;
  const a = footage[entry.index % footage.length] as Image[];
  return standIn(a[i] as Image, 0.12 * Math.sin((i / FRAMES) * 2 * Math.PI));
}

/** Frame `i` of an item's preview. */
function drawFrame(still: StillRenderer, entry: Entry, i: number): Uint8Array {
  const person = personFor(entry, i);
  still.compositor.setPersons(
    person ? new Map([[0, { mask: person.mask, crop: [1, 1] as const }]]) : new Map(),
  );
  return still.render(frameLayers(entry, i));
}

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
  if (entry.text) {
    const time = textTime(entry, i);
    const clip = plain(a[i] as Image);
    if (time === null) return [clip];
    const text = previewText(entry);
    return [clip, { ...plain(a[i] as Image), text: { text, time, scene: null } }];
  }
  if (data.kind !== "transition") {
    const picture = personFor(entry, i)?.image ?? (a[i] as Image);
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
    return itemLayers(picture, data, use, i * FRAME);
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
  const still = rendererFor(entry, WIDTH, HEIGHT, (_key, message) => errors.push(message));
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
    await readyFor(still, entry);
    for (let i = 0; i < FRAMES; i++) {
      paint(canvas, drawFrame(still, entry, i));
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
  const kind: string = entry.filter
    ? "filter"
    : entry.caption
      ? "captionStyle"
      : entry.text
        ? "textAnimation"
        : (entry.data.kind ?? "effect");
  // Caption styles are checked by the golden page's determinism cases, not here.
  if (entry.caption)
    return { key, kind, errors: [], determinism: null, endpoints: null, frameTime: null };
  const errors: string[] = [];
  const make = (width = WIDTH, height = HEIGHT) =>
    rendererFor(entry, width, height, (_key, message) => {
      if (!errors.includes(message)) errors.push(message);
    });
  const transition = kind === "transition";
  // An odd frame inside the clip (inside the transition's window for a transition).
  const n = transition ? LEAD + Math.floor(WINDOW / 2) + 1 : 13;

  const cold = make();
  let alone: Uint8Array;
  try {
    await readyFor(cold, entry);
    alone = drawFrame(cold, entry, n);
  } finally {
    cold.dispose();
  }
  const played = make();
  let last: Uint8Array = new Uint8Array();
  let start: Uint8Array | null = null;
  let end: Uint8Array | null = null;
  try {
    await readyFor(played, entry);
    for (let i = 0; i <= n; i++) last = drawFrame(played, entry, i);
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
    await readyFor(big, entry);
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
    const person = personFor(entry, at);
    if (person) big.compositor.setPersons(new Map([[0, { mask: person.mask, crop: [1, 1] }]]));
    const layers = frameLayers(entry, at);
    const withItem = time(() => layers);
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
  await loadTextFonts();
  window.renderlyPreviews = {
    keys: () => [...items.keys()],
    add: addFromTool,
    render,
    check: checkItem,
  };
} catch (error) {
  window.previewsError = error instanceof Error ? error.message : String(error);
}
