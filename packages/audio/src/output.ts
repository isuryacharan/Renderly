// eslint-disable-next-line @typescript-eslint/triple-slash-reference -- Vite's ambient `?worker&url` module type, needed by every package that imports this file
/// <reference path="./vite-env.d.ts" />
// Main-thread side of audio playback. The AudioContext must live here (it does not exist in
// workers); after setup the main thread only forwards play, stop and new mix levels and, every
// 100 ms, writes the output-time mapping into the clock buffer. The mix itself runs in the
// AudioWorklet, from one ring per lane that the decode worker fills.

import { superviseWorker, type Flicks, type MediaInput } from "@renderly/media";
import {
  OUTPUT_SAMPLE_RATE,
  type AudioOpenResult,
  type FromAudioDecoder,
  type ToAudioDecoder,
} from "./audio-decoder";
import { ClockBuffer } from "./clock";
import { toFrames } from "./cut-frames";
import { laneRings, mixStart } from "./lane-mix";
import type { MixPlan } from "./mix";
import { METER_SLOTS } from "./playback-core";
import processorUrl from "./processor?worker&url";
import { PROCESSOR_NAME, type ToProcessor } from "./processor-protocol";

const MAPPING_INTERVAL_MS = 100;

export interface FillResult {
  session: number;
  frames: number;
  error: string | null;
}

export interface AudioOutput {
  /** Shared with the render worker, which follows it. */
  readonly clock: SharedArrayBuffer;
  /** Opens every source's audio; one result per source. */
  load(sources: MediaInput[]): Promise<AudioOpenResult[]>;
  /**
   * Starts session `session` at timeline time `from`, mixing `plan`. It plays once the render
   * worker sets the go flag.
   */
  play(session: number, from: Flicks, plan: MixPlan): void;
  /** New volumes, pans and fades for the session playing; `plan` must read the same samples. */
  update(session: number, plan: MixPlan): void;
  /**
   * Peak levels since they were last zeroed: [master left, master right, track 0, ...]. The meters
   * read them once per display frame and zero them.
   */
  readonly levels: Float32Array;
  /** Test hook: the next session's mix, `seconds` long, from its first sample. */
  captureNext(
    seconds: number,
  ): () => { first: number; left: Float32Array; right: Float32Array } | null;
  /** Fades out and stops. */
  stop(): void;
  diagnostics(): ReturnType<ClockBuffer["diagnostics"]>;
  /** Calls `listener` when a source's sound fails to decode during playback (once per source and load). */
  onSourceError(listener: (source: number, message: string) => void): void;
  /** How the most recent session's decode ended: samples written, or the error. */
  lastFill(): FillResult | null;
  resetDiagnostics(): void;
  readonly context: AudioContext;
  /** Tests only: ends the decode worker the way a crash does. */
  testKill(): void;
  dispose(): void;
}

export interface AudioOutputOptions {
  /**
   * The decode worker died (decision 0022): the sound cannot go on. The owner disposes this
   * output and starts another. Until then the worklet plays silence (its rings run dry).
   */
  onFailure?: (reason: string) => void;
}

export async function createAudioOutput(options: AudioOutputOptions = {}): Promise<AudioOutput> {
  const context = new AudioContext({ sampleRate: OUTPUT_SAMPLE_RATE, latencyHint: "interactive" });
  await context.audioWorklet.addModule(processorUrl);
  const clock = new ClockBuffer();
  const meters = new SharedArrayBuffer(METER_SLOTS * 4);
  const node = new AudioWorkletNode(context, PROCESSOR_NAME, {
    numberOfInputs: 0,
    outputChannelCount: [2],
    processorOptions: { clock: clock.buffer, meters },
  });
  node.connect(context.destination);
  const toProcessor = (message: ToProcessor) => node.port.postMessage(message);

  const worker = new Worker(new URL("./audio-worker.ts", import.meta.url), {
    type: "module",
    name: "audio-decode",
  });
  const watch = superviseWorker(worker, {
    name: "audio decode",
    onFailure: (reason) => {
      for (const resolve of pending.values()) resolve(new Error(reason));
      pending.clear();
      options.onFailure?.(reason);
    },
  });
  const toDecoder = (message: ToAudioDecoder) => worker.postMessage(message);
  let nextId = 1;
  const pending = new Map<number, (results: AudioOpenResult[] | Error) => void>();
  let lastFill: FillResult | null = null;
  const sourceErrorListeners: ((source: number, message: string) => void)[] = [];
  worker.onmessage = (event: MessageEvent<FromAudioDecoder>) => {
    const message = event.data;
    if (message.type === "loaded") {
      pending.get(message.id)?.(message.results);
      pending.delete(message.id);
    } else if (message.type === "error" && message.id !== undefined) {
      pending.get(message.id)?.(new Error(message.message));
      pending.delete(message.id);
    } else if (message.type === "source-error") {
      for (const listener of sourceErrorListeners) listener(message.source, message.message);
    } else if (message.type === "filled") {
      lastFill = { session: message.session, frames: message.frames, error: null };
    } else if (message.type === "error" && message.session !== undefined) {
      lastFill = { session: message.session, frames: 0, error: message.message };
    }
  };

  const mapping = setInterval(() => {
    if (context.state !== "running") return;
    const stamp = context.getOutputTimestamp();
    if (stamp.contextTime === undefined || stamp.performanceTime === undefined) return;
    clock.writeMapping(stamp.contextTime, performance.timeOrigin + stamp.performanceTime);
  }, MAPPING_INTERVAL_MS);

  return {
    clock: clock.buffer,
    context,
    async load(sources) {
      const id = nextId++;
      const results = await new Promise<AudioOpenResult[] | Error>((resolve) => {
        if (watch.failed) return resolve(new Error("The audio decoder stopped"));
        pending.set(id, resolve);
        toDecoder({ type: "load", id, sources });
      });
      if (results instanceof Error) throw results;
      return results;
    },
    play(session, from, plan) {
      void context.resume();
      const rings = laneRings(plan, OUTPUT_SAMPLE_RATE);
      const lanes = rings.map((ring) => ({ ring: ring.buffer, capacity: ring.capacity }));
      const first = toFrames(from, OUTPUT_SAMPLE_RATE);
      // Audio effects need their declared history: the lanes start that far before (0047).
      const start = mixStart(plan, first);
      toProcessor({ type: "start", session, lanes, plan, first });
      toDecoder({
        type: "fill",
        session,
        from: start === first ? from : (start * 705_600_000) / OUTPUT_SAMPLE_RATE,
        lanes: lanes.map((lane, i) => ({ ...lane, cuts: plan.lanes[i] ?? [] })),
      });
    },
    update(session, plan) {
      toProcessor({ type: "update", session, plan });
    },
    levels: new Float32Array(meters),
    captureNext(seconds) {
      const frames = Math.round(seconds * OUTPUT_SAMPLE_RATE);
      const header = new SharedArrayBuffer(8);
      const left = new SharedArrayBuffer(frames * 4);
      const right = new SharedArrayBuffer(frames * 4);
      toProcessor({ type: "capture", header, left, right });
      const counts = new Int32Array(header);
      return () =>
        Atomics.load(counts, 0) < frames
          ? null
          : {
              first: Atomics.load(counts, 1),
              left: new Float32Array(left).slice(),
              right: new Float32Array(right).slice(),
            };
    },
    stop() {
      toProcessor({ type: "stop" });
      toDecoder({ type: "stop" });
    },
    diagnostics: () => clock.diagnostics(),
    onSourceError: (listener) => void sourceErrorListeners.push(listener),
    lastFill: () => lastFill,
    resetDiagnostics: () => clock.resetDiagnostics(),
    testKill: () => watch.kill(),
    dispose() {
      watch.dispose();
      clearInterval(mapping);
      worker.terminate();
      void context.close();
    },
  };
}
