// Prerendered ranges (S9.3, decision 0055), the part without a GPU: how a timeline is cut into
// ranges, what names a range's pictures (its key), which ranges an edit leaves as they were, and
// what a range is likely to cost. The export worker renders ranges (exporter.ts), the render worker
// plays them (renderer.ts), the editor keeps them.

import {
  effectItemKey,
  flicksPerFrame,
  stableHash,
  type BackgroundSettings,
  type CaptionStyleValue,
  type GraphText,
  type Rate,
} from "@renderly/core";
import {
  frameDraws,
  runDraw,
  runIdAt,
  sourceTime,
  type FrameDraw,
  type Run,
  type Timeline,
} from "./timeline";
import { frameTextFor } from "./text-scene";

/**
 * Raised by hand when the same inputs give other pictures (a shader or a draw changed). Releases
 * are told apart anyway (the build's version is in the key); this is for work between them.
 */
export const RENDER_REVISION = 1;

const RANGE_SECONDS = 2;

/** Frames in a range: two seconds, whole frames. */
export const rangeFrames = (fps: Rate): number => Math.ceil((RANGE_SECONDS * fps[0]) / fps[1]);

/** A range's length in flicks. */
export const rangeLength = (fps: Rate): number => rangeFrames(fps) * flicksPerFrame(fps);

/** A prerendered range as the renderer plays it: its file, and the timeline time it covers. */
export interface CachedRange {
  key: string;
  file: Blob;
  start: number;
  end: number;
}

/**
 * Names the contents a picture is drawn from, by what is in them. Null means "not here now" (a LUT
 * or a font still loading): the pictures that need it have no key yet.
 */
export interface PictureContent {
  /** The file behind source `index` of the edit list. */
  media(index: number): string | null;
  lut(id: string): string | null;
  /** A pack effect or transition, by `pack/item@version` and the pinned hash. */
  effect(key: string, hash: string): string | null;
  sticker(key: string): string | null;
  /** A text animation or caption style. */
  textItem(key: string, hash: string): string | null;
  captionStyle(key: string, hash: string): CaptionStyleValue | undefined;
  /** Every face given to texts: any of them may stand in for a character another lacks. */
  fonts(): string | null;
  /**
   * What finds people (S11.1, decision 0059), for a clip whose cut-out or effects read the person
   * mask; null while there is none, so a frame without its masks is never kept.
   */
  persons(): string | null;
  /** Whether a pack effect reads the person mask. */
  readsPersons(key: string): boolean;
  /** The background picture's file. */
  picture(file: string): string | null;
}

/** What a sequence's pictures depend on besides the timeline. */
export interface PictureSettings {
  width: number;
  height: number;
  fps: Rate;
  background: BackgroundSettings;
  /** The codec settings and the build: other settings are other files. */
  salt: string;
}

class Missing extends Error {}

/** Everything the picture at `t` is drawn from, as plain data; null when some of it is not here. */
export function pictureAt(
  timeline: Timeline,
  t: number,
  settings: PictureSettings,
  content: PictureContent,
): unknown {
  const need = (value: string | null): string => {
    if (value === null) throw new Missing();
    return value;
  };
  const size = { width: settings.width, height: settings.height };
  const decoded = new Map<number, unknown>();
  const draws = timeline.layers.flatMap(({ layer }, i): FrameDraw[] => {
    const run = timeline.runs[runIdAt(timeline, i, t)];
    if (!run) return [];
    decoded.set(layer, () => [
      need(content.media(run.source)),
      // The source's own time, whichever way it plays (`reverse` counts from its end).
      sourceTime(run, t),
      run.reverse ?? null,
      run.freeze ?? false,
      run.retime ?? null,
    ]);
    return [runDraw(layer, run, t)];
  });
  const textOf = (text: GraphText, time: number) => {
    const frame = frameTextFor(text, time, size, content.captionStyle);
    return [
      need(content.fonts()),
      frame,
      frame.animations.map((a) =>
        a.item === undefined ? null : need(content.textItem(a.item, a.hash ?? "")),
      ),
    ];
  };
  const drawOf = (draw: FrameDraw): unknown => {
    const { transform } = draw;
    const masks = [transform.mask, ...(transform.masks ?? []).map((use) => use.values)];
    // Not read by the compositor, so not part of the picture: layer numbers (the list is in
    // order), clip ids (mattes are resolved), chains (multiplied into the transform's nest).
    return {
      transform: {
        ...transform,
        effects: transform.effects.map((use) => [
          { ...use, id: undefined },
          need(content.effect(effectItemKey(use), use.hash)),
        ]),
      },
      ...(!draw.sticker &&
      !draw.generator &&
      !draw.shape &&
      (transform.cutout || transform.effects.some((e) => content.readsPersons(effectItemKey(e))))
        ? { persons: need(content.persons()) }
        : {}),
      ...(transform.lut ? { lut: need(content.lut(transform.lut)) } : {}),
      ...(masks.some((m) => m?.shape === "text") ? { maskFonts: need(content.fonts()) } : {}),
      ...(transform.grade.grain > 0 ? { seed: draw.seed } : {}),
      ...(transform.effects.length > 0 ? { clipTime: draw.clipTime } : {}),
      ...(draw.motion ? { motion: draw.motion } : {}),
      ...(draw.adjustment ? { adjustment: true } : {}),
      ...(draw.text ? { text: textOf(draw.text.text, draw.text.time) } : {}),
      ...(draw.sticker
        ? { sticker: [need(content.sticker(draw.sticker.key)), draw.sticker.time] }
        : {}),
      ...(draw.shape ? { shape: [draw.shape.shape, draw.shape.time] } : {}),
      ...(draw.generator
        ? {
            generator: [
              { ...draw.generator.use, id: undefined },
              need(content.effect(effectItemKey(draw.generator.use), draw.generator.use.hash)),
              draw.generator.time,
            ],
          }
        : {}),
      ...(draw.matte
        ? { matte: [draw.matte.channel, draw.matte.invert, drawOf(draw.matte.source)] }
        : {}),
      ...(draw.group
        ? { group: [draw.group.box, draw.group.depth, draw.group.members.map(drawOf)] }
        : {}),
      ...(draw.transition
        ? {
            transition: [
              draw.transition.pair.use,
              need(
                content.effect(
                  effectItemKey(draw.transition.pair.use),
                  draw.transition.pair.use.hash,
                ),
              ),
              t - draw.transition.pair.start,
              t - draw.transition.pair.at,
              t - draw.transition.pair.end,
              drawOf(draw.transition.from),
              drawOf(draw.transition.to),
            ],
          }
        : draw.adjustment || draw.text || draw.shape || draw.sticker || draw.generator || draw.group
          ? {}
          : { picture: (decoded.get(draw.layer) as (() => unknown) | undefined)?.() ?? null }),
    };
  };
  return frameDraws(timeline, draws, t).map(drawOf);
}

/** The sequence's share of every key. Null while the background picture is not here. */
function settingsText(settings: PictureSettings, content: PictureContent): string | null {
  const { background } = settings;
  const picture =
    background.kind === "image" && background.image ? content.picture(background.image.file) : "";
  if (picture === null) return null;
  return JSON.stringify([RENDER_REVISION, settings, picture]);
}

const sha256 = async (text: string): Promise<string> => {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest).slice(0, 16)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
};

const SHAPES_KEPT = 4096;

/**
 * The keys of a timeline's ranges, kept through edits. `set` takes the timeline as it is now and is
 * quick: a range whose *shape* (everything that touches it, as the edit list has it) is one seen
 * before has its key at once, so an edit or an undo knows straight away which ranges are safe to
 * show. `compute` works one other range's key out, frame by frame.
 */
export class RangeKeys {
  private timeline: Timeline | null = null;
  private settings: PictureSettings | null = null;
  private content: PictureContent | null = null;
  private shapes: (string | null)[] = [];
  /** Keys by shape, newest last. Null: something its pictures need was not here. */
  private readonly known = new Map<string, string | null>();

  /** How many ranges the timeline has. */
  get count(): number {
    return this.shapes.length;
  }

  /** `stamp` changes whenever what `content` names changes. */
  set(timeline: Timeline, settings: PictureSettings, content: PictureContent, stamp: string): void {
    this.timeline = timeline;
    this.settings = settings;
    this.content = content;
    const length = rangeLength(settings.fps);
    const count = Math.ceil(timeline.duration / length);
    const parts: string[][] = Array.from({ length: count }, () => []);
    const add = (kind: string, start: number, end: number, value: unknown) => {
      const text = `${kind}${stableHash(JSON.stringify(value))}`;
      const last = Math.min(count - 1, Math.ceil(end / length) - 1);
      for (let i = Math.max(0, Math.floor(start / length)); i <= last; i++) parts[i]?.push(text);
    };
    // Not the quick copy, which only playback reads, nor the numbers of the source and the layer.
    const runOf = (run: Run) => ({
      ...run,
      quick: undefined,
      layer: undefined,
      source: run.source < 0 ? null : content.media(run.source),
    });

    // Bottom first: the order is part of the shape, the layers' numbers are not.
    const layers = [
      ...timeline.layers.map(({ layer, ids }) => ({
        layer,
        runs: ids.map((id) => timeline.runs[id] as Run),
      })),
      ...timeline.adjustments.map((l) => ({ ...l, adjustment: true })),
      ...timeline.stickers,
      ...timeline.texts,
      ...timeline.shapes,
    ].sort((a, b) => a.layer - b.layer);
    layers.forEach(({ runs, ...layer }, order) => {
      for (const run of runs)
        add("adjustment" in layer ? "a" : "r", run.start, run.end, [order, runOf(run)]);
    });
    for (const { layer, pieces, ...tr } of timeline.transitions)
      add("t", tr.start, tr.end, [
        layers.findIndex((l) => l.layer === layer),
        layers.findIndex((l) => l.layer === pieces),
        tr,
      ]);
    const base = stableHash([settingsText(settings, content), stamp]);
    this.shapes = parts.map((list, i) => {
      if (list.length === 0) return null;
      // Only what touches the range, in order; the order numbers inside are relative to it.
      const end = Math.min(timeline.duration, (i + 1) * length);
      return stableHash([base, i, end, list]);
    });
  }

  /** A range's key: null when it has none (nothing in it, or something it needs is not here). */
  key(index: number): string | null | undefined {
    const shape = this.shapes[index];
    return shape === null || shape === undefined ? null : this.known.get(shape);
  }

  /** Names a range by everything that touches it: the same range as before when it is the same. */
  shape(index: number): string | null {
    return this.shapes[index] ?? null;
  }

  /** Nothing is drawn in the range. */
  empty(index: number): boolean {
    return (this.shapes[index] ?? null) === null;
  }

  /** Works a range's key out, or gives the known one. */
  async compute(index: number): Promise<string | null> {
    const shape = this.shapes[index];
    const { timeline, settings, content } = this;
    if (!shape || !timeline || !settings || !content) return null;
    const known = this.known.get(shape);
    if (known !== undefined) return known;
    const text = rangeText(timeline, index, settings, content);
    const key = text === null ? null : await sha256(text);
    this.known.set(shape, key);
    if (this.known.size > SHAPES_KEPT) {
      const oldest = this.known.keys().next().value;
      if (oldest !== undefined) this.known.delete(oldest);
    }
    return key;
  }

  /** Something that was not here may be now: ranges without a key are worked out again. */
  retry(): void {
    for (const [shape, key] of this.known) if (key === null) this.known.delete(shape);
  }
}

/** What a range's key is the hash of; null when something its pictures need is not here. */
export function rangeText(
  timeline: Timeline,
  index: number,
  settings: PictureSettings,
  content: PictureContent,
): string | null {
  const base = settingsText(settings, content);
  if (base === null) return null;
  const { from, frames } = rangeAt(index, settings.fps, timeline.duration);
  const step = flicksPerFrame(settings.fps);
  const out = [base];
  try {
    for (let k = 0; k < frames; k++)
      out.push(JSON.stringify(pictureAt(timeline, from + k * step, settings, content)));
  } catch (error) {
    if (error instanceof Missing) return null;
    throw error;
  }
  return out.join("\n");
}

/** Where range `index` begins, and its frames (the last range ends with the timeline). */
export function rangeAt(
  index: number,
  fps: Rate,
  duration: number,
): { from: number; to: number; frames: number } {
  const step = flicksPerFrame(fps);
  const from = index * rangeLength(fps);
  const frames = Math.max(0, Math.min(rangeFrames(fps), Math.ceil((duration - from) / step)));
  return { from, to: from + frames * step, frames };
}

// --- what a range costs ---

/** What playing a range asks of the machine, read off the timeline. */
export interface RangeLoad {
  /** The most layers decoded at once. */
  decoded: number;
  /** Pack effects and transitions drawn in it, by item key, with how many draw at once. */
  effects: Map<string, number>;
}

/** Each range's load. */
export function rangeLoads(timeline: Timeline, fps: Rate): RangeLoad[] {
  const length = rangeLength(fps);
  const count = Math.ceil(timeline.duration / length);
  return Array.from({ length: count }, (_, i) => {
    const from = i * length;
    const to = from + length;
    const touching = (runs: readonly Run[]) => runs.filter((r) => r.start < to && r.end > from);
    const decoding = touching(timeline.runs);
    let decoded = 0;
    for (const { start } of decoding) {
      const at = Math.max(from, start);
      decoded = Math.max(decoded, decoding.filter((r) => r.start <= at && at < r.end).length);
    }
    const effects = new Map<string, number>();
    const add = (key: string) => effects.set(key, (effects.get(key) ?? 0) + 1);
    // One clip after another on a layer does not draw twice at once.
    const byLayer = [
      ...timeline.layers.map(({ ids }) => ids.map((id) => timeline.runs[id] as Run)),
      ...[...timeline.adjustments, ...timeline.stickers, ...timeline.texts, ...timeline.shapes].map(
        (l) => l.runs,
      ),
    ];
    for (const runs of byLayer) {
      const keys = new Set<string>();
      for (const run of touching(runs)) {
        for (const use of run.transform.effects) keys.add(effectItemKey(use));
        for (const link of run.chain ?? [])
          for (const use of link.transform.effects) keys.add(effectItemKey(use));
      }
      for (const key of keys) add(key);
    }
    for (const tr of timeline.transitions)
      if (tr.start < to && tr.end > from) add(effectItemKey(tr.use));
    return { decoded, effects };
  });
}

/** How a range played live: the sequence's frames due in it, and those not seen on time. */
export interface RangePlay {
  start: number;
  due: number;
  missed: number;
}

/** The share of frames a range may miss and still count as playing at full rate. */
const MISSED_SHARE = 0.02;
/** The share of a frame's time its effects may be expected to take. */
const BUDGET_SHARE = 0.7;

/** Why a range should be rendered: it was seen to miss frames, or is expected to. */
export type RangeNeed = "missed" | "decoders" | "effects";

/**
 * Whether a range needs rendering: what was measured while it played live decides when there is a
 * measurement; otherwise its load is weighed against the decoders this device gives the preview
 * and each effect's measured time.
 */
export function rangeNeed(
  load: RangeLoad,
  played: RangePlay | undefined,
  device: { decoders: number; effectMs: ReadonlyMap<string, number>; fps: Rate },
): RangeNeed | null {
  const half = Math.ceil(rangeFrames(device.fps) / 2);
  if (played && played.due >= half)
    return played.missed >= 2 && played.missed > played.due * MISSED_SHARE ? "missed" : null;
  if (load.decoded > device.decoders) return "decoders";
  let ms = 0;
  for (const [key, times] of load.effects) ms += (device.effectMs.get(key) ?? 0) * times;
  return ms > (BUDGET_SHARE * 1000 * device.fps[1]) / device.fps[0] ? "effects" : null;
}

// --- the codec ---

/** A key frame this often: playback may start anywhere in a range. */
export const CACHE_KEY_EVERY = 15;

export interface CacheEncoding {
  config: VideoEncoderConfig;
  /** The codec as the container names it. */
  codec: "avc" | "vp9";
  quantizer: number;
}

/**
 * How ranges may be encoded, best first (decision 0055 has the measurements). The rate only steers
 * a bitrate target, which a fixed quantizer has none of; stated as 30 because the hardware encoder
 * refuses 4K at 60.
 */
export function cacheEncodings(width: number, height: number): CacheEncoding[] {
  const large = width * height > 1920 * 1088;
  const common = { width, height, framerate: 30, bitrateMode: "quantizer" as const };
  return [
    {
      codec: "avc",
      quantizer: large ? 24 : 20,
      config: {
        ...common,
        codec: large ? "avc1.640034" : "avc1.64002a",
        hardwareAcceleration: "prefer-hardware",
        avc: { format: "avc" },
      },
    },
    {
      codec: "vp9",
      quantizer: 10,
      config: { ...common, codec: large ? "vp09.00.51.08" : "vp09.00.41.08" },
    },
  ];
}

/** The first of `cacheEncodings` this browser has; null when ranges cannot be rendered here. */
export async function cacheEncoding(width: number, height: number): Promise<CacheEncoding | null> {
  if (typeof VideoEncoder === "undefined") return null;
  for (const encoding of cacheEncodings(width, height)) {
    const found = await VideoEncoder.isConfigSupported(encoding.config).catch(() => null);
    if (found?.supported) return encoding;
  }
  return null;
}

/** Names the settings in a range's key. */
export const encodingName = (e: CacheEncoding) =>
  `${e.config.codec}-q${e.quantizer}-k${CACHE_KEY_EVERY}`;
