// What the AudioWorklet does each render quantum, as a plain class so it can be tested without
// an audio device: mix the lanes (lane-mix.ts), apply gain ramps, publish the clock and the
// levels the meters show.
//
// Every start and stop is a short gain ramp, so pausing, resuming and seeking never cut the
// waveform mid-cycle (an audible click). A new session that arrives while one is playing waits
// for the old one to fade out.

import { ClockBuffer, PlaybackState } from "./clock";
import type { LaneMix } from "./lane-mix";
import { LoudnessMeter } from "./loudness";
import type { MixPlan } from "./mix";

export const RAMP_SECONDS = 0.005;
/** Audio buffered before a session may start, so the first quanta never underrun. */
export const PREFILL_SECONDS = 0.1;
/** Pre-roll frames mixed per quantum while a session primes (a second takes ~24 quanta, 64 ms). */
export const PRIME_PER_QUANTUM = 2048;

interface Session {
  id: number;
  mix: LaneMix;
}

/** Tracks the meters have room for. */
export const METER_TRACKS = 64;

/**
 * Where the live loudness (S8.1) sits in the meters, after the tracks: momentary, short-term and
 * integrated loudness (LUFS), loudness range (LU) and true peak (dBTP) of what has played since
 * playback last started. The playback core writes them; the main thread only reads them.
 */
export const LOUDNESS_AT = 2 + METER_TRACKS;
export const LOUDNESS_SLOTS = 5;

/**
 * Levels for the meters, shared with the main thread: [master left, master right, track 0, ...],
 * peak magnitudes since the main thread last zeroed them, then the live loudness.
 */
export const METER_SLOTS = 2 + METER_TRACKS + LOUDNESS_SLOTS;

/**
 * Test hook: the mix as it was computed (before the start and stop ramps), from a session's first
 * sample. Header [samples written, timeline sample of the first], then left and right planes.
 */
export interface MixCapture {
  header: Int32Array;
  left: Float32Array;
  right: Float32Array;
}

export class PlaybackCore {
  private session: Session | null = null;
  private pending: Session | null = null;
  private state: PlaybackState = PlaybackState.Idle;
  private gain = 0;
  private target = 0;
  private consumed = 0;
  /** Context frame where the last consumed sample ends; null before any is consumed. */
  private consumedEnd: number | null = null;
  private readonly step: number;
  private readonly prefill: number;
  private readonly lastSample: number[];
  /** Quanta left during which output changes count as a transition, not steady play. */
  private transitionQuanta = 0;

  private capture: MixCapture | null = null;
  /** R128 meter of the session playing: what was mixed, before the start and stop ramps. */
  private loudness: LoudnessMeter | null = null;
  private loudnessBlocks = 0;

  constructor(
    private readonly clock: ClockBuffer,
    private readonly sampleRate: number,
    channels = 2,
    /** Where the meters read levels (METER_SLOTS floats), if anyone shows them. */
    private readonly meters: Float32Array | null = null,
  ) {
    this.step = 1 / Math.max(1, Math.round(RAMP_SECONDS * sampleRate));
    this.prefill = Math.round(PREFILL_SECONDS * sampleRate);
    this.lastSample = new Array<number>(channels).fill(0);
  }

  /** Starts a session. It plays once the clock's go flag names it and the lanes are prefilled. */
  start(id: number, mix: LaneMix): void {
    const next = { id, mix };
    if (this.state === PlaybackState.Playing || this.state === PlaybackState.Stopping) {
      this.pending = next;
      this.fadeOut();
    } else {
      this.activate(next);
    }
  }

  /** New volumes, pans and fades for a session that is playing; the decoded audio is the same. */
  update(id: number, plan: MixPlan): void {
    for (const session of [this.session, this.pending])
      if (session?.id === id) session.mix.mixer.update(plan);
  }

  /** Records the mix of the next session from its first sample (tests). */
  captureNext(capture: MixCapture): void {
    Atomics.store(capture.header, 0, 0);
    this.capture = capture;
  }

  /** Fades out and goes idle. */
  stop(): void {
    this.pending = null;
    if (this.state === PlaybackState.Playing) this.fadeOut();
    else if (this.state === PlaybackState.Priming) this.goIdle();
  }

  process(output: Float32Array[], currentFrame: number): void {
    const frames = output[0]?.length ?? 0;
    const session = this.session;

    // Audio effects' declared history is mixed away while priming, a slice each quantum so the
    // audio thread never stalls (decision 0047).
    if (session && this.state === PlaybackState.Priming) session.mix.prime(PRIME_PER_QUANTUM);
    if (
      session &&
      this.state === PlaybackState.Priming &&
      this.clock.goFor() === session.id &&
      session.mix.primed &&
      (session.mix.available() >= this.prefill || session.mix.done)
    ) {
      this.state = PlaybackState.Playing;
      this.target = 1;
      this.transitionQuanta = this.rampQuanta(frames);
    }

    if (
      session &&
      (this.state === PlaybackState.Playing || this.state === PlaybackState.Stopping)
    ) {
      const first = session.mix.position;
      const read = session.mix.mix(output, frames);
      for (const channel of output) channel.fill(0, read);
      if (read < frames && this.state === PlaybackState.Playing && !session.mix.done) {
        this.clock.countUnderrun();
      }
      this.record(output, first, read);
      this.publishLevels(session.mix);
      if (read > 0) this.measureLoudness(output, read);
      this.consumed += read;
      if (read > 0) this.consumedEnd = currentFrame + read;
      this.applyGain(output, frames);
      if (this.state === PlaybackState.Stopping && this.gain === 0) {
        this.goIdle();
        if (this.pending) this.activate(this.pending);
      }
    } else {
      for (const channel of output) channel.fill(0);
    }

    this.measureSteps(output, frames);
    if (this.session) {
      // After an underrun or the end, the last consumed sample stays where it was output, so
      // the heard time keeps catching up with it instead of stopping one output latency short.
      this.clock.publish(this.consumedEnd ?? currentFrame + frames, this.consumed, this.sampleRate);
    }
    this.clock.setState(this.state);
  }

  private record(output: Float32Array[], first: number, frames: number): void {
    const capture = this.capture;
    if (!capture || frames === 0) return;
    const done = Atomics.load(capture.header, 0);
    if (done === 0) Atomics.store(capture.header, 1, first);
    const n = Math.min(frames, capture.left.length - done);
    capture.left.set((output[0] as Float32Array).subarray(0, n), done);
    capture.right.set((output[1] ?? (output[0] as Float32Array)).subarray(0, n), done);
    Atomics.store(capture.header, 0, done + n);
    if (done + n >= capture.left.length) this.capture = null;
  }

  private publishLevels(mix: LaneMix): void {
    const meters = this.meters;
    const levels = mix.mixer.levels;
    if (meters) {
      meters[0] = Math.max(meters[0] ?? 0, levels.master[0]);
      meters[1] = Math.max(meters[1] ?? 0, levels.master[1]);
      const tracks = Math.min(levels.tracks.length, METER_TRACKS, meters.length - 2);
      for (let i = 0; i < tracks; i++)
        meters[2 + i] = Math.max(meters[2 + i] ?? 0, levels.tracks[i] ?? 0);
    }
    mix.mixer.resetLevels();
  }

  /** Measures what was mixed and publishes the live loudness (integrated at 10 Hz, range at 1 Hz). */
  private measureLoudness(output: Float32Array[], frames: number): void {
    const meters = this.meters;
    if (!meters || meters.length < LOUDNESS_AT + LOUDNESS_SLOTS) return;
    const meter = (this.loudness ??= new LoudnessMeter(this.sampleRate, 2, { histograms: true }));
    meter.push(output, frames);
    meters[LOUDNESS_AT] = meter.momentary();
    meters[LOUDNESS_AT + 1] = meter.shortTerm();
    meters[LOUDNESS_AT + 4] = meter.truePeak();
    const blocks = meter.subBlocks;
    if (blocks !== this.loudnessBlocks) {
      meters[LOUDNESS_AT + 2] = meter.integrated();
      if (Math.floor(blocks / 10) !== Math.floor(this.loudnessBlocks / 10))
        meters[LOUDNESS_AT + 3] = meter.range();
      this.loudnessBlocks = blocks;
    }
  }

  private activate(session: Session): void {
    this.session = session;
    // Loudness is measured from where playback starts.
    this.loudness = null;
    this.loudnessBlocks = 0;
    if (this.meters && this.meters.length >= LOUDNESS_AT + LOUDNESS_SLOTS)
      this.meters.fill(-Infinity, LOUDNESS_AT, LOUDNESS_AT + LOUDNESS_SLOTS);
    this.pending = null;
    this.state = PlaybackState.Priming;
    this.gain = 0;
    this.target = 0;
    this.consumed = 0;
    this.consumedEnd = null;
    this.clock.setSession(session.id, PlaybackState.Priming);
  }

  private fadeOut(): void {
    this.state = PlaybackState.Stopping;
    this.target = 0;
    this.transitionQuanta = this.rampQuanta(128);
  }

  private goIdle(): void {
    this.session = null;
    this.state = PlaybackState.Idle;
    this.gain = 0;
    this.target = 0;
  }

  private rampQuanta(frames: number): number {
    return Math.ceil(1 / this.step / Math.max(1, frames)) + 2;
  }

  private applyGain(output: Float32Array[], frames: number): void {
    for (let i = 0; i < frames; i++) {
      if (this.gain < this.target) this.gain = Math.min(this.target, this.gain + this.step);
      else if (this.gain > this.target) this.gain = Math.max(this.target, this.gain - this.step);
      for (const channel of output) channel[i] = (channel[i] ?? 0) * this.gain;
    }
  }

  /** Records the largest sample-to-sample change, to detect clicks. */
  private measureSteps(output: Float32Array[], frames: number): void {
    let largest = 0;
    output.forEach((channel, c) => {
      let previous = this.lastSample[c] ?? 0;
      for (let i = 0; i < frames; i++) {
        const sample = channel[i] ?? 0;
        largest = Math.max(largest, Math.abs(sample - previous));
        previous = sample;
      }
      this.lastSample[c] = previous;
    });
    if (this.transitionQuanta > 0) {
      this.transitionQuanta--;
      this.clock.recordSteps(0, largest);
    } else {
      this.clock.recordSteps(largest, 0);
    }
  }
}
