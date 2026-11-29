// What the export dialog remembers in this browser (localStorage, not the project: encoders
// belong to the machine, and settings to the person): the last choice, and which encoders worked
// or failed in a real export. Probing asks WebCodecs (through mediabunny) what this machine can
// encode, so the dialog only offers what works.

import { canEncodeAudio, canEncodeVideo, type VideoCodec } from "mediabunny";
import { validChoice, type ExportChoice, type SoundCodec } from "./options";

const KEY = "renderly:export:v1";

export type EncoderRecord = Record<string, "worked" | "failed">;

interface Memory {
  choice?: unknown;
  encoders?: EncoderRecord;
}

type Store = Pick<Storage, "getItem" | "setItem">;
const storage = (): Store | null => {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
};

function read(store: Store | null): Memory {
  try {
    const value = JSON.parse(store?.getItem(KEY) ?? "null") as Memory | null;
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}

function write(store: Store | null, memory: Memory): void {
  try {
    store?.setItem(KEY, JSON.stringify(memory));
  } catch {
    // private mode or full: remembered for this page only
  }
}

export function lastChoice(store: Store | null = storage()): ExportChoice {
  return validChoice(read(store).choice);
}

export function rememberChoice(choice: ExportChoice, store: Store | null = storage()): void {
  write(store, { ...read(store), choice });
}

export function encoderRecord(store: Store | null = storage()): EncoderRecord {
  const encoders = read(store).encoders;
  return encoders && typeof encoders === "object" ? { ...encoders } : {};
}

/** Records how an export with these encoders ended ("video:avc", "audio:aac"). */
export function rememberEncoders(
  keys: string[],
  outcome: "worked" | "failed",
  store: Store | null = storage(),
): void {
  const memory = read(store);
  const encoders = { ...(memory.encoders ?? {}) };
  for (const key of keys) encoders[key] = outcome;
  write(store, { ...memory, encoders });
}

export interface Encoders {
  video: Set<VideoCodec>;
  audio: Set<SoundCodec>;
}

const VIDEO: VideoCodec[] = ["avc", "hevc", "vp9", "av1", "vp8"];
const AUDIO: SoundCodec[] = ["aac", "opus"];

/** Which encoders this machine has for a picture of this size and rate. */
export async function probeEncoders(width: number, height: number, fps: number): Promise<Encoders> {
  const safely = (check: Promise<boolean>) => check.catch(() => false);
  const [video, audio] = await Promise.all([
    Promise.all(
      VIDEO.map((codec) =>
        safely(canEncodeVideo(codec, { width, height, bitrate: 8e6, frameRate: fps })),
      ),
    ),
    Promise.all(
      AUDIO.map((codec) =>
        safely(
          canEncodeAudio(codec, { numberOfChannels: 2, sampleRate: 48_000, bitrate: 128_000 }),
        ),
      ),
    ),
  ]);
  return {
    video: new Set(VIDEO.filter((_, i) => video[i])),
    audio: new Set(AUDIO.filter((_, i) => audio[i])),
  };
}
