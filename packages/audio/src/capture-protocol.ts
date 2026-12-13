// Shared memory between the microphone's AudioWorklet and the page (S8.4). Kept apart from
// capture-processor.ts, whose top-level code only runs inside an AudioWorkletGlobalScope.

export const CAPTURE_NAME = "renderly-capture";

/** The capture node's state: whether it records, where it began, its level, samples it lost. */
export class CaptureState {
  static readonly BYTES = 4 * 4 + 2 * 8;
  private readonly ints: Int32Array;
  private readonly floats: Float64Array;

  constructor(readonly buffer = new SharedArrayBuffer(CaptureState.BYTES)) {
    this.ints = new Int32Array(buffer, 0, 4);
    this.floats = new Float64Array(buffer, 16, 2);
  }

  /** Samples that found the ring full and were lost. */
  get lost(): number {
    return Atomics.load(this.ints, 1);
  }

  lose(samples: number): void {
    Atomics.add(this.ints, 1, samples);
  }

  /** The context frame of the first recorded sample, or null before it. */
  get first(): number | null {
    return Atomics.load(this.ints, 0) === 1 ? (this.floats[0] as number) : null;
  }

  begin(frame: number): void {
    this.floats[0] = frame;
    Atomics.store(this.ints, 1, 0);
    Atomics.store(this.ints, 0, 1);
  }

  clear(): void {
    Atomics.store(this.ints, 0, 0);
  }

  /** The loudest sample since the level was last taken. */
  raise(peak: number): void {
    if (peak > (this.floats[1] as number)) this.floats[1] = peak;
  }

  takeLevel(): number {
    const peak = this.floats[1] as number;
    this.floats[1] = 0;
    return peak;
  }
}

export type ToCapture =
  /** Records into a one-channel ring of `capacity` samples from the next quantum on. */
  { type: "record"; ring: SharedArrayBuffer; capacity: number } | { type: "stop" };
