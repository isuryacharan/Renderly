// The sound a speech model hears: one channel at 16 kHz, read window by window from a stream of
// decoded audio, so a long track is never decoded whole into memory (AGENTS rule 3: the file is
// read by byte range through mediabunny's BlobSource; only the part of the sound the current window
// needs is held).
//
// Time 0 is the media's time 0 as everywhere in @renderly/media (the first video frame, or for
// sound alone the sound's own start), so word times line up with what plays and with the peaks.
// The channels are averaged, then converted to 16 kHz by the same band-limited resampler that
// plays and exports sound (`@renderly/audio`), so any window gives the same samples as any other
// reading of the same span.

import { Resampler } from "@renderly/audio/resample";
import type { SampleSource } from "@renderly/audio/stretch";
import { ALL_FORMATS, AudioSampleSink, BlobSource, Input, type AudioSample } from "mediabunny";

/** The rate Whisper's feature extractor expects. */
export const SPEECH_RATE = 16_000;

/**
 * Source samples at the source's own rate, appended as they are decoded and dropped once no
 * window needs them, read by absolute index (silence outside what is held).
 */
export class MonoBuffer implements SampleSource {
  /** Absolute index of `data[0]`. */
  private base = 0;
  private data = new Float32Array(1 << 16);
  private length = 0;

  /** Absolute index one past the last sample held. */
  get end(): number {
    return this.base + this.length;
  }

  /** Appends `samples` starting at absolute index `at`: a gap is silence, an overlap is skipped. */
  write(at: number, samples: Float32Array): void {
    if (this.length === 0 && at > this.base) this.base = at;
    let from = 0;
    if (at < this.end) from = Math.min(samples.length, this.end - at);
    const gap = Math.max(0, at - this.end);
    const needed = this.length + gap + samples.length - from;
    if (needed > this.data.length) {
      const grown = new Float32Array(Math.max(needed, this.data.length * 2));
      grown.set(this.data.subarray(0, this.length));
      this.data = grown;
    }
    this.data.fill(0, this.length, this.length + gap);
    this.length += gap;
    this.data.set(samples.subarray(from), this.length);
    this.length += samples.length - from;
  }

  /** Forgets every sample before absolute index `index`. */
  drop(index: number): void {
    const n = Math.min(this.length, Math.max(0, index - this.base));
    if (n === 0) return;
    this.data.copyWithin(0, n, this.length);
    this.length -= n;
    this.base += n;
  }

  read(start: number, out: Float32Array[], length: number): void {
    const plane = out[0] as Float32Array;
    plane.fill(0, 0, length);
    const from = Math.max(start, this.base);
    const to = Math.min(start + length, this.end);
    if (to > from) plane.set(this.data.subarray(from - this.base, to - this.base), from - start);
  }
}

/** A stream of mono source samples: each call gives the next decoded piece, or null at the end. */
export type MonoPieces = () => Promise<{ at: number; samples: Float32Array } | null>;

/**
 * Reads 16 kHz windows from a stream of mono source samples. Windows must be read in order of
 * their start (they may overlap): samples before a window's start are released.
 */
export class SpeechReader {
  private readonly buffer = new MonoBuffer();
  private readonly resampler: Resampler;
  private ended = false;

  constructor(
    sourceRate: number,
    private readonly pieces: MonoPieces,
  ) {
    this.resampler = new Resampler(sourceRate, SPEECH_RATE, 1);
  }

  /** Samples held, for tests and memory checks. */
  get held(): number {
    return this.buffer.end;
  }

  /** 16 kHz samples [from, from + count) of media time (index 0 at media time 0). */
  async read(from: number, count: number): Promise<Float32Array> {
    const span = this.resampler.span(from, count);
    this.buffer.drop(span.lo);
    while (!this.ended && this.buffer.end < span.hi) {
      const piece = await this.pieces();
      if (piece) this.buffer.write(piece.at, piece.samples);
      else this.ended = true;
    }
    const out = new Float32Array(count);
    this.resampler.render(this.buffer, from, count, [out]);
    return out;
  }
}

export interface SpeechSource {
  /** Seconds of sound from media time 0 (the end of the media). */
  duration: number;
  reader: SpeechReader;
  close(): void;
}

/**
 * Opens `file`'s audio stream `stream` (the first when there is no such stream) for reading 16 kHz
 * windows from media second `from` on. Null when the file has no sound that can be decoded.
 */
export async function openSpeech(
  file: Blob,
  options: { stream?: number; from?: number } = {},
): Promise<SpeechSource | null> {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    const tracks = await input.getAudioTracks();
    const track = tracks[options.stream ?? 0] ?? tracks[0];
    if (!track || !(await track.canDecode())) {
      input.dispose();
      return null;
    }
    const video = await input.getPrimaryVideoTrack();
    // As in the peaks: without video, encoder priming at negative times is skipped.
    const origin = video
      ? await video.getFirstTimestamp()
      : Math.max(0, await track.getFirstTimestamp());
    const duration = Math.max(0, (await input.computeDuration()) - origin);
    const rate = track.sampleRate;
    const sink = new AudioSampleSink(track);
    // Start a little early so the resampler's first window has the samples before it.
    const startAt = Math.max(0, (options.from ?? 0) - 0.5) + origin;
    const samples = sink.samples(startAt)[Symbol.asyncIterator]();
    let plane = new Float32Array(0);
    const pieces: MonoPieces = async () => {
      const next = await samples.next();
      if (next.done) return null;
      const sample: AudioSample = next.value;
      try {
        const frames = sample.numberOfFrames;
        const channels = sample.numberOfChannels;
        const mono = new Float32Array(frames);
        if (plane.length < frames) plane = new Float32Array(frames);
        for (let c = 0; c < channels; c++) {
          sample.copyTo(plane, { planeIndex: c, format: "f32-planar", frameCount: frames });
          for (let i = 0; i < frames; i++) mono[i] = (mono[i] as number) + (plane[i] as number);
        }
        if (channels > 1) for (let i = 0; i < frames; i++) mono[i] = (mono[i] as number) / channels;
        // Placed by the source's own rate; a rate change mid-stream is not followed.
        return { at: Math.round((sample.timestamp - origin) * rate), samples: mono };
      } finally {
        sample.close();
      }
    };
    return {
      duration,
      reader: new SpeechReader(rate, pieces),
      close: () => {
        void samples.return?.();
        input.dispose();
      },
    };
  } catch (error) {
    input.dispose();
    throw error;
  }
}
