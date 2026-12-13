// The export dialog's choices, its presets, and how a choice becomes the engine's settings. Pure:
// the dialog, the tests and the jobs all read the same functions.

import { FLICKS_PER_SECOND, type Rate } from "@renderly/core";
import type { ExportContainer, ExportQuality, ExportSettings } from "@renderly/engine";
import type { VideoCodec } from "mediabunny";
import { t } from "../i18n";

export type ExportKind = "video" | "audio" | "gif" | "frame";
export type VideoContainer = "mp4" | "mov" | "webm" | "mkv";
export type SoundCodec = "aac" | "opus";
/** Sound-only files: WAV (16-bit PCM), M4A (AAC in MP4) or Ogg (Opus). */
export type AudioFormat = "wav" | "m4a" | "ogg";
/** Captions in a video export: drawn into the picture, or left out of it (subtitle files only). */
export type CaptionsMode = "burn" | "off";
/** Subtitle files written next to an exported video (S4.8). */
export type Sidecar = "none" | "srt" | "vtt" | "both";

export interface ExportChoice {
  kind: ExportKind;
  /** A preset id, or "custom" once a field has been changed by hand. */
  preset: string;
  container: VideoContainer;
  videoCodec: VideoCodec;
  /** The output's shorter side in pixels; 0 keeps the sequence's own size. */
  size: number;
  /** "sequence", or an exact rate written "num/den". */
  rate: string;
  quality: ExportQuality | "bitrate";
  videoMbps: number;
  audioCodec: SoundCodec;
  audioKbps: number;
  audioFormat: AudioFormat;
  gifWidth: number;
  gifFps: number;
  /** Captions drawn into the picture (default) or left out of it. */
  captions: CaptionsMode;
  /** Subtitle files next to the video, when the sequence has captions. */
  sidecar: Sidecar;
}

/** Timeline times [from, to) in flicks. */
export interface ExportRange {
  from: number;
  to: number;
}

export const CONTAINER_NAMES: Record<VideoContainer, string> = {
  mp4: "MP4",
  mov: "QuickTime (MOV)",
  webm: "WebM",
  mkv: "Matroska (MKV)",
};

export const CODEC_NAMES: Record<string, string> = {
  avc: "H.264",
  hevc: "HEVC (H.265)",
  vp9: "VP9",
  av1: "AV1",
  vp8: "VP8",
  aac: "AAC",
  opus: "Opus",
};

/** Video codecs each container can hold, in the order they are offered. */
export const CONTAINER_CODECS: Record<VideoContainer, VideoCodec[]> = {
  mp4: ["avc", "hevc", "av1", "vp9"],
  mov: ["avc", "hevc"],
  webm: ["vp9", "av1", "vp8"],
  mkv: ["avc", "hevc", "vp9", "av1"],
};

export const CONTAINER_AUDIO: Record<VideoContainer, SoundCodec[]> = {
  mp4: ["aac", "opus"],
  mov: ["aac"],
  webm: ["opus"],
  mkv: ["aac", "opus"],
};

/**
 * The containers this browser can write a video with sound into (R.3): at least one of the
 * container's video codecs and one of its sound codecs can be encoded here.
 */
export function workingContainers(encoders: {
  video: ReadonlySet<string>;
  audio: ReadonlySet<string>;
}): VideoContainer[] {
  return (Object.keys(CONTAINER_CODECS) as VideoContainer[]).filter(
    (container) =>
      CONTAINER_CODECS[container].some((codec) => encoders.video.has(codec)) &&
      CONTAINER_AUDIO[container].some((codec) => encoders.audio.has(codec)),
  );
}

export const AUDIO_FORMATS: Record<AudioFormat, { label: string; codec: SoundCodec | null }> = {
  wav: { label: t("export.audioFormat.wav"), codec: null },
  m4a: { label: t("export.audioFormat.m4a"), codec: "aac" },
  ogg: { label: t("export.audioFormat.ogg"), codec: "opus" },
};

export const QUALITY_NAMES: Record<ExportChoice["quality"], string> = {
  low: t("export.quality.low"),
  medium: t("export.quality.medium"),
  high: t("export.quality.high"),
  "very-high": t("export.quality.veryHigh"),
  bitrate: t("export.quality.bitrate"),
};

export const SIZES = [0, 2160, 1440, 1080, 720, 540, 360];
export const AUDIO_KBPS = [96, 128, 192, 256, 320];
export const GIF_WIDTHS = [320, 480, 640, 800];
export const GIF_FPS = [10, 12, 15, 20, 25];

/** Output frame rates: whole and NTSC rates up to 60, each a whole number of flicks a frame. */
export const RATES: { value: string; label: string }[] = [
  [24000, 1001],
  [24, 1],
  [25, 1],
  [30000, 1001],
  [30, 1],
  [50, 1],
  [60000, 1001],
  [60, 1],
].map(([num, den]) => {
  const rate: Rate = [num as number, den as number];
  return { value: `${rate[0]}/${rate[1]}`, label: `${rateLabel(rate)} fps` };
});

export function rateLabel([num, den]: Rate): string {
  const fps = num / den;
  return Number.isInteger(fps) ? String(fps) : (Math.floor(fps * 100) / 100).toFixed(2);
}

export interface Preset {
  id: string;
  label: string;
  /** Shown under the list. */
  hint: string;
  /** The sequence shapes the preset is for; another shape gets a note. */
  aspects?: [number, number][];
  choice: Partial<ExportChoice>;
}

export const PRESETS: Preset[] = [
  {
    id: "hd",
    label: t("export.preset.hd"),
    hint: t("export.preset.hd.hint"),
    choice: {
      container: "mp4",
      videoCodec: "avc",
      size: 1080,
      rate: "sequence",
      quality: "high",
      audioCodec: "aac",
      audioKbps: 192,
    },
  },
  {
    id: "uhd",
    label: t("export.preset.uhd"),
    hint: t("export.preset.uhd.hint"),
    choice: {
      container: "mp4",
      videoCodec: "avc",
      size: 2160,
      rate: "sequence",
      quality: "high",
      audioCodec: "aac",
      audioKbps: 256,
    },
  },
  {
    id: "vertical",
    label: t("export.preset.vertical"),
    hint: t("export.preset.vertical.hint"),
    aspects: [[9, 16]],
    choice: {
      container: "mp4",
      videoCodec: "avc",
      size: 1080,
      rate: "sequence",
      quality: "high",
      audioCodec: "aac",
      audioKbps: 192,
    },
  },
  {
    id: "square",
    label: t("export.preset.square"),
    hint: t("export.preset.square.hint"),
    aspects: [[1, 1]],
    choice: {
      container: "mp4",
      videoCodec: "avc",
      size: 1080,
      rate: "sequence",
      quality: "high",
      audioCodec: "aac",
      audioKbps: 192,
    },
  },
  {
    id: "web",
    label: t("export.preset.web"),
    hint: t("export.preset.web.hint"),
    choice: {
      container: "webm",
      videoCodec: "vp9",
      size: 720,
      rate: "sequence",
      quality: "medium",
      audioCodec: "opus",
      audioKbps: 128,
    },
  },
  {
    id: "master",
    label: t("export.preset.master"),
    hint: t("export.preset.master.hint"),
    choice: {
      container: "mp4",
      videoCodec: "avc",
      size: 0,
      rate: "sequence",
      quality: "very-high",
      audioCodec: "aac",
      audioKbps: 320,
    },
  },
];

/**
 * Video platforms' published upload recommendations (2026): H.264 with AAC in MP4, the frame
 * rate the footage was made at (so the sequence's), the platform's size for the shape. Bitrates
 * are left to the quality target. Platforms re-encode what is uploaded, so "high" quality and a
 * generous AAC bitrate give them the most to work from.
 */
const platform = (size: number, audioKbps: number): Partial<ExportChoice> => ({
  container: "mp4",
  videoCodec: "avc",
  size,
  rate: "sequence",
  quality: "high",
  audioCodec: "aac",
  audioKbps,
});

/** Presets named after the platforms a video goes to (listed in their own group). */
export const PLATFORM_PRESETS: Preset[] = [
  {
    id: "youtube",
    label: t("export.preset.youtube"),
    hint: t("export.preset.youtube.hint"),
    aspects: [[16, 9]],
    choice: platform(1080, 320),
  },
  {
    id: "youtube4k",
    label: t("export.preset.youtube4k"),
    hint: t("export.preset.youtube4k.hint"),
    aspects: [[16, 9]],
    choice: platform(2160, 320),
  },
  {
    id: "shorts",
    label: t("export.preset.shorts"),
    hint: t("export.preset.shorts.hint"),
    aspects: [[9, 16]],
    choice: platform(1080, 320),
  },
  {
    id: "tiktok",
    label: t("export.preset.tiktok"),
    hint: t("export.preset.tiktok.hint"),
    aspects: [[9, 16]],
    choice: platform(1080, 192),
  },
  {
    id: "reels",
    label: t("export.preset.reels"),
    hint: t("export.preset.reels.hint"),
    aspects: [[9, 16]],
    choice: platform(1080, 192),
  },
  {
    id: "instagram",
    label: t("export.preset.instagram"),
    hint: t("export.preset.instagram.hint"),
    aspects: [
      [4, 5],
      [1, 1],
    ],
    choice: platform(1080, 192),
  },
];

/** Every preset: the shape presets, then the platforms'. */
export const ALL_PRESETS: Preset[] = [...PRESETS, ...PLATFORM_PRESETS];

export const DEFAULT_CHOICE: ExportChoice = {
  kind: "video",
  preset: "hd",
  container: "mp4",
  videoCodec: "avc",
  size: 1080,
  rate: "sequence",
  quality: "high",
  videoMbps: 16,
  audioCodec: "aac",
  audioKbps: 192,
  audioFormat: "wav",
  gifWidth: 480,
  gifFps: 15,
  captions: "burn",
  sidecar: "none",
};

/** The choice with a preset applied. */
export function applyPreset(choice: ExportChoice, id: string): ExportChoice {
  const preset = ALL_PRESETS.find((p) => p.id === id);
  return preset ? { ...choice, ...preset.choice, preset: id } : { ...choice, preset: "custom" };
}

/**
 * A choice read back from storage: unknown or broken fields fall back to the defaults. Fields added
 * since a choice was stored (the captions and subtitle choice, R.1) take their defaults too, so
 * `renderly:export:v1` keeps its key: an older choice reads as before, with captions burned in.
 */
export function validChoice(saved: unknown): ExportChoice {
  const out: ExportChoice = { ...DEFAULT_CHOICE };
  if (!saved || typeof saved !== "object") return out;
  const s = saved as Record<string, unknown>;
  const pick = <K extends keyof ExportChoice>(key: K, ok: (v: unknown) => boolean) => {
    if (ok(s[key])) out[key] = s[key] as ExportChoice[K];
  };
  const oneOf = (list: readonly unknown[]) => (v: unknown) => list.includes(v);
  const positive = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v > 0;
  pick("kind", oneOf(["video", "audio", "gif", "frame"]));
  pick("preset", (v) => typeof v === "string");
  pick("container", oneOf(Object.keys(CONTAINER_CODECS)));
  pick("videoCodec", oneOf(["avc", "hevc", "vp9", "av1", "vp8"]));
  pick("size", oneOf(SIZES));
  pick("rate", (v) => v === "sequence" || RATES.some((r) => r.value === v));
  pick("quality", oneOf(Object.keys(QUALITY_NAMES)));
  pick("videoMbps", (v) => positive(v) && (v as number) <= 500);
  pick("audioCodec", oneOf(["aac", "opus"]));
  pick("audioKbps", oneOf(AUDIO_KBPS));
  pick("audioFormat", oneOf(Object.keys(AUDIO_FORMATS)));
  pick("gifWidth", oneOf(GIF_WIDTHS));
  pick("gifFps", oneOf(GIF_FPS));
  pick("captions", oneOf(["burn", "off"]));
  pick("sidecar", oneOf(["none", "srt", "vtt", "both"]));
  if (!CONTAINER_CODECS[out.container].includes(out.videoCodec))
    out.videoCodec = CONTAINER_CODECS[out.container][0] as VideoCodec;
  if (!CONTAINER_AUDIO[out.container].includes(out.audioCodec))
    out.audioCodec = CONTAINER_AUDIO[out.container][0] as SoundCodec;
  return out;
}

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/** The output size for a sequence: the same shape, its shorter side `short` (0: unchanged). */
export function outputSize(
  width: number,
  height: number,
  short: number,
): { width: number; height: number } {
  if (short <= 0) return { width: even(width), height: even(height) };
  const scale = short / Math.min(width, height);
  return { width: even(width * scale), height: even(height * scale) };
}

/** A GIF's size: `width` wide (never wider than the sequence), the sequence's shape. */
export function gifSize(width: number, height: number, gifWidth: number) {
  const w = Math.min(gifWidth, width);
  return { width: even(w), height: even((height * w) / width) };
}

export function parseRate(value: string, sequence: Rate): Rate {
  if (value === "sequence") return sequence;
  const [num, den] = value.split("/").map(Number);
  return num && den ? [num, den] : sequence;
}

/** True when the sequence's shape is none of the preset's (a vertical preset on a wide sequence). */
export function aspectMismatch(preset: Preset | undefined, width: number, height: number): boolean {
  if (!preset?.aspects) return false;
  return preset.aspects.every(([a, b]) => Math.abs(width / height - a / b) > 0.01);
}

/**
 * Chooses captions in or out of the picture. Leaving them out with no subtitle file chosen turns
 * the SRT file on, so the words are not lost; burning them in keeps the subtitle choice.
 */
export function chooseCaptions(choice: ExportChoice, captions: CaptionsMode): ExportChoice {
  return {
    ...choice,
    captions,
    sidecar: captions === "off" && choice.sidecar === "none" ? "srt" : choice.sidecar,
  };
}

/** Whether an export of `choice` draws captions into the picture (only a video leaves them out). */
export const burnsCaptions = (choice: ExportChoice): boolean =>
  choice.kind !== "video" || choice.captions === "burn";

/** The file a choice writes: its extension, type and what the save picker shows. */
export function fileType(choice: ExportChoice): {
  extension: string;
  mime: string;
  description: string;
} {
  switch (choice.kind) {
    case "frame":
      return { extension: "png", mime: "image/png", description: t("export.fileType.png") };
    case "gif":
      return { extension: "gif", mime: "image/gif", description: t("export.fileType.gif") };
    case "audio":
      return choice.audioFormat === "wav"
        ? { extension: "wav", mime: "audio/wav", description: t("export.fileType.wav") }
        : choice.audioFormat === "ogg"
          ? { extension: "ogg", mime: "audio/ogg", description: t("export.fileType.ogg") }
          : { extension: "m4a", mime: "audio/mp4", description: t("export.fileType.m4a") };
    default: {
      const types: Record<VideoContainer, [string, string]> = {
        mp4: ["mp4", "video/mp4"],
        mov: ["mov", "video/quicktime"],
        webm: ["webm", "video/webm"],
        mkv: ["mkv", "video/x-matroska"],
      };
      const [extension, mime] = types[choice.container];
      return {
        extension,
        mime,
        description: t("export.fileType.video", { format: CONTAINER_NAMES[choice.container] }),
      };
    }
  }
}

/** A file name from the project's name, safe on every system. */
export function fileName(project: string, choice: ExportChoice): string {
  const base =
    project
      .replace(/[\\/:*?"<>|]/g, " ")
      .replace(/\p{Cc}/gu, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 100) || t("export.fileName.fallback");
  return `${base}.${fileType(choice).extension}`;
}

/** What a sequence contributes to the settings: its size, rate, background and LUTs. */
export interface SequenceBasis {
  width: number;
  height: number;
  fps: Rate;
  background: ExportSettings["background"];
  luts: ExportSettings["luts"];
  /** Pack effects the clips use (S3.2). */
  effects?: ExportSettings["effects"];
  /** Sticker items the sticker clips show (S3.10). */
  stickers?: ExportSettings["stickers"];
  /** Image files image clips show (decision 0064). */
  images?: ExportSettings["images"];
  /** Fonts text clips use (S4.3). */
  fonts?: ExportSettings["fonts"];
  /** Text-related pack items the texts name (S4.5 text animations, S4.8 caption styles). */
  textItems?: ExportSettings["textItems"];
  /** The picture of a picture background (version 18), by its file. */
  backgroundImages?: ExportSettings["backgroundImages"];
}

/** The engine's settings for a video, sound or GIF export of `range` (null: everything). */
export function toSettings(
  choice: ExportChoice,
  basis: SequenceBasis,
  range: ExportRange | null,
): ExportSettings {
  const common = {
    ...(basis.background ? { background: basis.background } : {}),
    ...(basis.luts ? { luts: basis.luts } : {}),
    ...(basis.backgroundImages && Object.keys(basis.backgroundImages).length > 0
      ? { backgroundImages: basis.backgroundImages }
      : {}),
    ...(basis.effects ? { effects: basis.effects } : {}),
    ...(basis.stickers ? { stickers: basis.stickers } : {}),
    ...(basis.images && Object.keys(basis.images).length > 0 ? { images: basis.images } : {}),
    ...(basis.fonts?.length ? { fonts: basis.fonts } : {}),
    ...(basis.textItems && Object.keys(basis.textItems).length > 0
      ? { textItems: basis.textItems }
      : {}),
    ...(range ? { range: { from: range.from, to: range.to } } : {}),
  };
  if (choice.kind === "gif") {
    const size = gifSize(basis.width, basis.height, choice.gifWidth);
    return {
      ...size,
      fps: choice.gifFps,
      frameRate: [choice.gifFps, 1],
      videoBitrate: 0,
      audioBitrate: 0,
      container: "gif",
      ...common,
    };
  }
  if (choice.kind === "audio") {
    const format = AUDIO_FORMATS[choice.audioFormat];
    const container: ExportContainer =
      choice.audioFormat === "wav" ? "wav" : choice.audioFormat === "ogg" ? "ogg" : "mp4";
    return {
      width: even(basis.width),
      height: even(basis.height),
      fps: Math.round(basis.fps[0] / basis.fps[1]),
      frameRate: basis.fps,
      videoBitrate: 0,
      audioBitrate: choice.audioKbps * 1000,
      audioOnly: true,
      container,
      audioCodec: format.codec ?? "pcm-s16",
      ...common,
    };
  }
  const rate = parseRate(choice.rate, basis.fps);
  return {
    ...outputSize(basis.width, basis.height, choice.size),
    fps: Math.round(rate[0] / rate[1]),
    frameRate: rate,
    videoBitrate: Math.round(choice.videoMbps * 1e6),
    audioBitrate: choice.audioKbps * 1000,
    container: choice.container,
    videoCodec: choice.videoCodec,
    audioCodec: choice.audioCodec,
    ...(choice.quality === "bitrate" ? {} : { quality: choice.quality }),
    ...common,
  };
}

/** Frames a video or GIF export of `range` writes (what the progress counts). */
export function frameCount(settings: ExportSettings, range: ExportRange): number {
  const [num, den] = settings.frameRate ?? [settings.fps, 1];
  return Math.ceil((range.to - range.from) / ((FLICKS_PER_SECOND * den) / num));
}
