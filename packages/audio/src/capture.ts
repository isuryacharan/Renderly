// eslint-disable-next-line @typescript-eslint/triple-slash-reference -- Vite's ambient `?worker&url` module type, needed by every package that imports this file
/// <reference path="./vite-env.d.ts" />
// Recording from a microphone on the playback's own AudioContext (S8.4, decision 0050), so what is
// recorded and what is played are counted on one clock. The recorded samples go through a shared
// ring to whoever drains it (a worker that writes them to the project folder).

import captureUrl from "./capture-processor?worker&url";
import { CAPTURE_NAME, CaptureState, type ToCapture } from "./capture-protocol";
import { ClockBuffer, PlaybackState } from "./clock";
import { AudioRing } from "./ring";

/** Sound the ring holds: how long the draining side may stall before samples are lost. */
const RING_SECONDS = 30;

export interface Microphone {
  readonly context: AudioContext;
  /** The loudest sample since the last call, 0 to 1. */
  takeLevel(): number;
  /** Starts recording into a new ring; its `first` is known once the first samples are in. */
  record(): { ring: SharedArrayBuffer; capacity: number };
  /** The context frame of the first recorded sample, or null before it. */
  first(): number | null;
  /** Samples lost because the ring was full. */
  lost(): number;
  /** Ends the recording: the ring is marked complete after its last sample. */
  stop(): void;
  close(): void;
}

const loaded = new WeakMap<AudioContext, Promise<void>>();

export async function openMicrophone(
  context: AudioContext,
  stream: MediaStream,
): Promise<Microphone> {
  let module = loaded.get(context);
  if (!module) loaded.set(context, (module = context.audioWorklet.addModule(captureUrl)));
  await module;
  const state = new CaptureState();
  const source = context.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(context, CAPTURE_NAME, {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    outputChannelCount: [1],
    processorOptions: { state: state.buffer },
  });
  const tell = (message: ToCapture) => node.port.postMessage(message);
  source.connect(node);
  // Connected so the browser runs it; its output is silence.
  node.connect(context.destination);
  return {
    context,
    takeLevel: () => state.takeLevel(),
    record() {
      state.clear();
      const capacity = Math.round(RING_SECONDS * context.sampleRate);
      const ring = AudioRing.create(1, capacity);
      tell({ type: "record", ring: ring.buffer, capacity });
      return { ring: ring.buffer, capacity };
    },
    first: () => state.first,
    lost: () => state.lost,
    stop: () => tell({ type: "stop" }),
    close() {
      tell({ type: "stop" });
      source.disconnect();
      node.disconnect();
    },
  };
}

/**
 * The playback session running now and the context frame its first sample was played at, or null
 * while none is. The frame is constant as long as the sound never ran dry.
 */
export function playingSession(
  clock: SharedArrayBuffer,
): { session: number; start: number } | null {
  const reading = new ClockBuffer(clock).read();
  if (!reading || reading.state !== PlaybackState.Playing || reading.consumed <= 0) return null;
  return { session: reading.session, start: reading.quantumEndFrame - reading.consumed };
}

/**
 * Seconds between a sample being made by the audio graph and it reaching the speakers, as the
 * browser reports it now; null when it does not.
 */
export function outputDelay(context: AudioContext): number | null {
  const stamp = context.getOutputTimestamp();
  if (stamp.contextTime && stamp.performanceTime) {
    const heard = stamp.contextTime + (performance.now() - stamp.performanceTime) / 1000;
    const delay = context.currentTime - heard;
    if (delay >= 0 && delay < 2) return delay;
  }
  const told = context.outputLatency || context.baseLatency;
  return Number.isFinite(told) && told > 0 ? told : null;
}

/**
 * Where in a take, in samples, the sound that belongs to the session's first moment is.
 *
 * The session's first sample leaves the graph at context frame `start`, is heard `output` seconds
 * later, and what the person does at that instant comes back into the graph `input` seconds after
 * it: at frame `start + (output + input) × rate`. The take began at frame `first`.
 */
export function takeOffset(values: {
  start: number;
  first: number;
  rate: number;
  output: number;
  input: number;
}): number {
  const { start, first, rate, output, input } = values;
  return Math.round(start + (output + input) * rate - first);
}
