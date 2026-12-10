// What a loudness normalisation stores (version 25, S8.1): the gain the mix applies, worked out by
// a command from a measurement, and the measurement and target it came from, so the interface can
// say what was done and the same gain is applied by preview and export alike. Shared by the
// clip's `loudness` component and the sequence's `loudness` (the master).

import { z } from "./zod";

export const loudnessFields = {
  /** Decibels the mix applies: the target less the measured loudness, lowered to keep the ceiling. */
  gain: z.number().min(-60).max(60).default(0),
  /** The loudness asked for, in LUFS. */
  target: z.number().min(-50).max(0).default(-16),
  /** The highest true peak allowed after the gain, in dBTP. */
  ceiling: z.number().min(-20).max(0).default(-1),
  /** Integrated loudness measured before the gain, in LUFS (over the -70 LUFS absolute gate). */
  measured: z.number().min(-70).max(20).default(-16),
  /** True peak measured before the gain, in dBTP. */
  truePeak: z.number().min(-150).max(40).default(-1),
  /** Loudness range measured, in LU. */
  range: z.number().min(0).max(100).default(0),
};

export const LoudnessNormalisation = z.strictObject(loudnessFields);
