// What an export works from: the project evaluated once, at the moment the export starts. The
// edit list, the mix plan, the files, the background and the LUTs are plain data made here and
// copied into the export worker, so editing afterwards (the project store makes a new project
// for every edit and never changes an old one) cannot reach a running export.

import {
  evaluateAudio,
  evaluateSequence,
  type BackgroundSettings,
  type Project,
  type Rate,
} from "@renderly/core";
import {
  cutsFromGraph,
  mediaImageKey,
  OUTPUT_SAMPLE_RATE,
  planMix,
  type Cut,
  type EffectItemData,
  type LutData,
  type MediaImageData,
  type MixPlan,
  type StickerData,
  type TextFontData,
  type TextItemData,
  type ExportSettings,
  type BackgroundImageData,
} from "@renderly/engine";
import { imageData } from "./images";
import { toSettings, type ExportChoice, type ExportRange } from "./options";

export interface ExportSnapshot {
  /** The engine's source list: `cuts` and `mix` index into it. */
  files: File[];
  cuts: Cut[];
  mix: MixPlan;
  width: number;
  height: number;
  fps: Rate;
  background: BackgroundSettings;
  luts: Record<string, LutData>;
  /** The pack effects the clips use, by pack/item@version (S3.2). */
  effects: Record<string, EffectItemData>;
  /** The sticker items the sticker clips show, by pack/item@version (S3.10). */
  stickers: Record<string, StickerData>;
  /** The image files image clips show (decision 0064), by their key. */
  images: Record<string, MediaImageData>;
  /** The fonts text clips are drawn with (S4.3), as their files. */
  fonts: TextFontData[];
  /** Text-related pack items texts name (S4.5 text animations, S4.8 caption styles), by key. */
  textItems: Record<string, TextItemData>;
  /** The picture of a picture background (version 18), by its file. */
  backgroundImages: Record<string, BackgroundImageData>;
  /** The sequence's length, pictures and sound. */
  duration: number;
  /** Clips left out because their file cannot be read now. */
  missing: number;
  /** Caption clips left out of the picture (the export chose captions not in the picture). */
  captionsLeftOut: number;
}

export interface SnapshotOptions {
  /**
   * False leaves caption clips out of the picture (R.1: subtitle files only). Only the cuts of
   * this export change: the project, the preview and the sound are untouched.
   */
  captions?: boolean;
}

/** The cuts without caption clips' (other texts stay). */
export function withoutCaptions(cuts: readonly Cut[]): Cut[] {
  return cuts.filter((cut) => cut.text?.caption === undefined);
}

/** A cut that draws words: a text clip, or a clip with a text mask (version 18). */
export const drawsWords = (cut: Cut): boolean =>
  Boolean(cut.text) || cut.transform?.mask?.shape === "text";

/**
 * Evaluates `sequenceId` of `project` for export. `fileOf` gives a media item's file when it can
 * be read now, else null; `luts` gives the parsed LUTs read so far.
 */
export function snapshotForExport(
  project: Project,
  sequenceId: string,
  fileOf: (media: string) => File | null,
  luts: ReadonlyMap<string, LutData>,
  effects: Record<string, EffectItemData> = {},
  stickers: Readonly<Record<string, StickerData>> = {},
  fonts: readonly TextFontData[] = [],
  textItems: Readonly<Record<string, TextItemData>> = {},
  options: SnapshotOptions = {},
  /** Background pictures read so far, by file (version 18). */
  pictures: ReadonlyMap<string, BackgroundImageData> = new Map(),
): ExportSnapshot {
  const available = (media: string) => fileOf(media) !== null;
  const graph = evaluateSequence(project, sequenceId, { available });
  const sound = evaluateAudio(project, sequenceId, { available });
  const files: File[] = [];
  const index = new Map<File, number>();
  const source = (media: string) => {
    const file = fileOf(media);
    if (!file) return null;
    let i = index.get(file);
    if (i === undefined) {
      i = files.length;
      files.push(file);
      index.set(file, i);
    }
    return i;
  };
  const all = cutsFromGraph(graph, source);
  const cuts = options.captions === false ? withoutCaptions(all) : all;
  const mix = planMix(sound, source, OUTPUT_SAMPLE_RATE);
  // Only the LUTs the clips can name, copied by the worker message.
  const named: Record<string, LutData> = {};
  for (const lut of project.luts) {
    const data = luts.get(lut.id);
    if (data) named[lut.id] = data;
  }
  // Only the stickers the clips show, copied by the worker message.
  const shown: Record<string, StickerData> = {};
  for (const cut of cuts) {
    const data = cut.sticker ? stickers[cut.sticker] : undefined;
    if (cut.sticker && data) shown[cut.sticker] = data;
  }
  const images: Record<string, MediaImageData> = {};
  for (const { id, image } of project.media) {
    const key = mediaImageKey(id);
    const file = image && cuts.some((cut) => cut.sticker === key) ? fileOf(id) : null;
    if (file) images[key] = imageData(project, key, file);
  }
  return {
    files,
    cuts,
    mix,
    width: graph.width,
    height: graph.height,
    fps: graph.fps,
    background: graph.background,
    luts: named,
    effects,
    stickers: shown,
    images,
    // Only when some clip is a text: the files are copied by the worker message.
    fonts: cuts.some(drawsWords) ? [...fonts] : [],
    // Text-related pack items (small JSON): all of them when some clip is a text.
    textItems: cuts.some(drawsWords) ? { ...textItems } : {},
    backgroundImages: Object.fromEntries(
      [graph.background.image?.file ?? ""].flatMap((file) => {
        const data = pictures.get(file);
        return data ? [[file, data]] : [];
      }),
    ),
    duration: Math.max(graph.duration, sound.duration),
    missing: graph.skipped.filter((s) => s.reason === "unavailable").length,
    captionsLeftOut: all.length - cuts.length,
  };
}

/**
 * The engine's settings for `choice` of `snap`. With captions left out of the picture the cuts
 * may end before the sequence (a sequence of captions alone has none): the export still runs to
 * the sequence's end, as long as it would with them burned in.
 */
export function exportSettings(
  choice: ExportChoice,
  snap: ExportSnapshot,
  range: ExportRange | null,
): ExportSettings {
  const settings = toSettings(choice, snap, range);
  return snap.captionsLeftOut > 0 ? { ...settings, duration: snap.duration } : settings;
}
