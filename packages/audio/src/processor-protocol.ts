// Shared between the main thread and the AudioWorklet processor. Kept apart from processor.ts,
// whose top-level code only runs inside an AudioWorkletGlobalScope.

import type { MixPlan } from "./mix";

export const PROCESSOR_NAME = "renderly-playback";

export type ToProcessor =
  /** Mixes `plan` from the lanes' rings, starting at timeline sample `first`. */
  | {
      type: "start";
      session: number;
      lanes: { ring: SharedArrayBuffer; capacity: number }[];
      plan: MixPlan;
      first: number;
    }
  /** New volumes, pans and fades for the session; the same samples are decoded. */
  | { type: "update"; session: number; plan: MixPlan }
  /** Test hook: records the next session's mix into these buffers. */
  | {
      type: "capture";
      header: SharedArrayBuffer;
      left: SharedArrayBuffer;
      right: SharedArrayBuffer;
    }
  | { type: "stop" };
