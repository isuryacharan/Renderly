// The AudioWorklet processor. Runs on the audio rendering thread; loaded by `createAudioOutput`.
// All logic is in PlaybackCore and the mix; this file only adapts them to the worklet API.

import { ClockBuffer } from "./clock";
import { LANE_CHANNELS, LaneMix } from "./lane-mix";
import { PlaybackCore } from "./playback-core";
import { PROCESSOR_NAME, type ToProcessor } from "./processor-protocol";
import { AudioRing } from "./ring";

/** The parts of AudioWorkletGlobalScope used here (not in TypeScript's DOM types). */
interface WorkletScope {
  AudioWorkletProcessor: new () => { readonly port: MessagePort };
  registerProcessor(name: string, processor: unknown): void;
  currentFrame: number;
  sampleRate: number;
}

const scope = globalThis as unknown as WorkletScope;

/** A render quantum: the most frames one `process` call mixes. */
const QUANTUM = 128;

class PlaybackProcessor extends scope.AudioWorkletProcessor {
  private readonly core: PlaybackCore;

  constructor(options: {
    processorOptions: { clock: SharedArrayBuffer; meters: SharedArrayBuffer };
  }) {
    super();
    const { clock, meters } = options.processorOptions;
    this.core = new PlaybackCore(
      new ClockBuffer(clock),
      scope.sampleRate,
      2,
      new Float32Array(meters),
    );
    this.port.onmessage = (event: MessageEvent<ToProcessor>) => {
      const message = event.data;
      switch (message.type) {
        case "start": {
          const rings = message.lanes.map(
            (lane) => new AudioRing(lane.ring, LANE_CHANNELS, lane.capacity),
          );
          this.core.start(
            message.session,
            new LaneMix(rings, message.plan, message.first, QUANTUM),
          );
          return;
        }
        case "update":
          this.core.update(message.session, message.plan);
          return;
        case "capture":
          this.core.captureNext({
            header: new Int32Array(message.header),
            left: new Float32Array(message.left),
            right: new Float32Array(message.right),
          });
          return;
        case "stop":
          this.core.stop();
          return;
      }
    };
  }

  process(_inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const output = outputs[0];
    if (output) this.core.process(output, scope.currentFrame);
    return true;
  }
}

scope.registerProcessor(PROCESSOR_NAME, PlaybackProcessor);
