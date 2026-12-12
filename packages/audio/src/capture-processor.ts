// The microphone's AudioWorklet (S8.4): mixes its input to one channel, keeps its level for the
// meter, and while recording writes it to a shared ring. Its output is silence: the microphone is
// never played back.

import { CAPTURE_NAME, CaptureState, type ToCapture } from "./capture-protocol";
import { AudioRing } from "./ring";

interface WorkletScope {
  AudioWorkletProcessor: new () => { readonly port: MessagePort };
  registerProcessor(name: string, processor: unknown): void;
  currentFrame: number;
}

const scope = globalThis as unknown as WorkletScope;

class CaptureProcessor extends scope.AudioWorkletProcessor {
  private readonly state: CaptureState;
  private ring: AudioRing | null = null;
  private begun = false;
  private readonly mono = new Float32Array(1024);
  private readonly planes = [this.mono];

  constructor(options: { processorOptions: { state: SharedArrayBuffer } }) {
    super();
    this.state = new CaptureState(options.processorOptions.state);
    this.port.onmessage = (event: MessageEvent<ToCapture>) => {
      const message = event.data;
      if (message.type === "record") {
        this.ring = new AudioRing(message.ring, 1, message.capacity);
        this.begun = false;
      } else {
        this.ring?.markComplete();
        this.ring = null;
      }
    };
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const input = inputs[0] ?? [];
    // A source that gives nothing (muted, or not started) is silence, so time keeps its place.
    const frames = Math.min(this.mono.length, outputs[0]?.[0]?.length ?? 128);
    const { mono } = this;
    mono.fill(0, 0, frames);
    for (const channel of input)
      for (let i = 0; i < frames; i++)
        mono[i] = (mono[i] as number) + (channel[i] as number) / input.length;
    let peak = 0;
    for (let i = 0; i < frames; i++) peak = Math.max(peak, Math.abs(mono[i] as number));
    this.state.raise(peak);
    if (this.ring) {
      if (!this.begun) {
        this.begun = true;
        this.state.begin(scope.currentFrame);
      }
      const written = this.ring.write(this.planes, 0, frames);
      if (written < frames) this.state.lose(frames - written);
    }
    return true;
  }
}

scope.registerProcessor(CAPTURE_NAME, CaptureProcessor);
