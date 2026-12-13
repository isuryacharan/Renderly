// What audio effects store (version 26, S8.2, decision 0047): an equaliser, a compressor, a
// limiter and, from version 34, noise reduction (S8.3, decision 0053). On a clip each is a
// repeatable component (with `keys`, in clip time); on a track and on the master they are lists of
// the same shapes, not keyed. Every default changes nothing but
// the compressor's and limiter's own work (an EQ at its defaults passes the sound unchanged).

import { ID_PATTERN } from "./ids";
import { z } from "./zod";

const id = z.string().regex(ID_PATTERN, "must be a 16-character id");
const hz = (min: number, max: number, value: number) => z.number().min(min).max(max).default(value);
const db = (min: number, max: number, value = 0) => z.number().min(min).max(max).default(value);

/**
 * A six-band equaliser (RBJ cookbook biquads): a low cut and a high cut (Butterworth, 12 dB an
 * octave, off by default), a low and a high shelf, and two peaking bands. Every gain starts at 0.
 */
export const audioEqFields = {
  id,
  enabled: z.boolean().default(true),
  lowCut: z.boolean().default(false),
  lowCutFrequency: hz(20, 1000, 80),
  lowShelfGain: db(-24, 24),
  lowShelfFrequency: hz(20, 1000, 100),
  peak1Gain: db(-24, 24),
  peak1Frequency: hz(20, 20000, 400),
  peak1Q: z.number().min(0.1).max(10).default(1),
  peak2Gain: db(-24, 24),
  peak2Frequency: hz(20, 20000, 3000),
  peak2Q: z.number().min(0.1).max(10).default(1),
  highShelfGain: db(-24, 24),
  highShelfFrequency: hz(1000, 20000, 8000),
  highCut: z.boolean().default(false),
  highCutFrequency: hz(1000, 20000, 16000),
};

/** A feed-forward, stereo-linked compressor with a soft knee (Giannoulis, Massberg, Reiss 2012). */
export const audioCompressorFields = {
  id,
  enabled: z.boolean().default(true),
  /** dBFS. */
  threshold: db(-60, 0, -18),
  ratio: z.number().min(1).max(20).default(4),
  /** dB, the width of the soft knee. */
  knee: db(0, 24, 6),
  /** Milliseconds. */
  attack: z.number().min(0.1).max(200).default(10),
  release: z.number().min(5).max(1000).default(150),
  /** dB added after the compression. */
  makeup: db(-12, 24),
};

/** A true-peak lookahead limiter (64 samples of lookahead at 48 kHz, fixed). */
export const audioLimiterFields = {
  id,
  enabled: z.boolean().default(true),
  /** dBTP: no sample or interpolated peak goes over it. */
  ceiling: db(-20, 0, -1),
  /** Milliseconds. */
  release: z.number().min(1).max(1000).default(50),
};

/** How many levels a noise profile has (packages/audio noise.ts says which frequencies). */
export const NOISE_PROFILE_BANDS = 77;

/** A noise profile: per band, the noise's level in dB (0 is white noise at full scale). */
export const NoiseProfile = z.array(z.number().min(-140).max(0)).length(NOISE_PROFILE_BANDS);

/**
 * Noise reduction (version 34): steady noise turned down where nothing else sounds. `profile` is
 * what the noise is like, learned once from the sound and stored, so playing and exporting never
 * depend on what was heard before; without one the sound passes unchanged.
 */
export const audioNoiseFields = {
  id,
  enabled: z.boolean().default(true),
  /** dB the noise is turned down. */
  reduction: db(0, 30, 12),
  /** dB added to the profile: higher takes more for noise. */
  sensitivity: db(-12, 12),
  profile: NoiseProfile.optional(),
};

export const AUDIO_EFFECT_TYPES = [
  "audioEq",
  "audioCompressor",
  "audioLimiter",
  "audioNoise",
] as const;
export type AudioEffectType = (typeof AUDIO_EFFECT_TYPES)[number];

export const AUDIO_EFFECT_FIELDS: Record<AudioEffectType, Record<string, z.ZodType>> = {
  audioEq: audioEqFields,
  audioCompressor: audioCompressorFields,
  audioLimiter: audioLimiterFields,
  audioNoise: audioNoiseFields,
};

/** The types that read ahead of what they give back: adding or removing one restarts playback. */
export const LOOKAHEAD_EFFECTS: readonly AudioEffectType[] = ["audioLimiter", "audioNoise"];

/** The fields of an audio effect that are numbers (and so may be keyed on a clip). */
export function audioEffectNumbers(type: AudioEffectType): string[] {
  return Object.entries(AUDIO_EFFECT_FIELDS[type])
    .filter(([key, schema]) => key !== "id" && schema.parse(undefined) !== undefined)
    .filter(([, schema]) => typeof schema.parse(undefined) === "number")
    .map(([key]) => key);
}

/** One node of a track's or the master's chain: the same shapes, never keyed. */
export const AudioEffect = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("audioEq"), ...audioEqFields }),
  z.strictObject({ type: z.literal("audioCompressor"), ...audioCompressorFields }),
  z.strictObject({ type: z.literal("audioLimiter"), ...audioLimiterFields }),
  z.strictObject({ type: z.literal("audioNoise"), ...audioNoiseFields }),
]);
export type AudioEffect = z.infer<typeof AudioEffect>;

/** A list of nodes with ids unique within it. */
export const AudioChain = z
  .array(AudioEffect)
  .max(16)
  .refine(
    (list) => new Set(list.map((e) => e.id)).size === list.length,
    "has two nodes with one id",
  );
