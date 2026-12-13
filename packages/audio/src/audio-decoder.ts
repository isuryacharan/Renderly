// Audio decode service, run in a worker. Decodes the lanes of a mix (mix.ts) from a timeline time
// onward and writes each, sample-exact, into its own ring buffer; the lanes fill side by side, so
// none waits for another. Each cut contributes exactly its samples on the timeline grid
// (cut-frames.ts); gaps and sources without audio are silence. Lanes are stereo: a mono stream is
// written to both sides. Media is read by byte range.
//
// Source time 0 is the first video frame of each file (as in @renderly/media), so audio and
// video share one time base even when the container starts the tracks at different timestamps.
//
// Cuts at other speeds (S2.5) are rendered through their time map (stretch.ts): time-stretched
// when they keep their pitch, else played like a tape. Their source is read forward through a
// window of decoded samples; outside the clip's source span it is silence.
//
// Sources at other sample rates are converted to 48 kHz as they are read (resample.ts), before
// the speed rendering, so the two compose: the time map reads a source already on the 48 kHz
// grid. Each converted sample is a pure function of its index, so any chunking and any start
// point give the same samples.
//
// A cut played backwards (S9.5) reads its source in blocks, each decoded forwards and turned
// round in memory, before the speed rendering, so a slowed or sped-up reversed clip works too.
//
// A cut whose sound fails to decode is silent from the failure on, and the failure is reported
// once per source (`source-error`), so the editor can say so on the clip.

import {
  ALL_FORMATS,
  AudioSampleSink,
  type AudioSample,
  BlobSource,
  Input,
  UnsupportedInputFormatError,
  UrlSource,
  type InputAudioTrack,
} from "mediabunny";
import type { Endpoint, Flicks, MediaInput } from "@renderly/media";
import { sourceOffset } from "@renderly/core/timemap";
import { cutFrames, toFrames, type AudioCut, type CutFrames } from "./cut-frames";
import { TimeStretch, Varispeed, type SampleSource } from "./stretch";
import { LANE_CHANNELS } from "./lane-mix";
import { Resampler, ResampledSource } from "./resample";
import { AudioRing } from "./ring";

/** The rate the output runs at. Sources at other rates are resampled to it. */
export const OUTPUT_SAMPLE_RATE = 48_000;
/** Source rates that play: those the media layer accepts (S1.6). */
export const MIN_SOURCE_RATE = 8_000;
export const MAX_SOURCE_RATE = 192_000;

/** Whether a stream at `rate` plays (resampled when it is not 48 kHz). */
export const playableRate = (rate: number): boolean =>
  Number.isInteger(rate) && rate >= MIN_SOURCE_RATE && rate <= MAX_SOURCE_RATE;

export type AudioOpenResult =
  | { ok: true; sampleRate: number; channels: number; codec: string | null }
  | { ok: false; reason: "no-audio-track" | "unsupported-format" }
  | { ok: false; reason: "unsupported-codec"; codec: string | null }
  | { ok: false; reason: "unsupported-sample-rate"; sampleRate: number };

export type ToAudioDecoder =
  /** Opens every source; replaces anything loaded before. */
  | { type: "load"; id: number; sources: MediaInput[] }
  /**
   * Decodes each lane's cuts from `from` into its ring until done or another fill or stop
   * arrives. Rings are stereo.
   */
  | { type: "fill"; session: number; from: Flicks; lanes: LaneFill[] }
  | { type: "stop" };

export type FromAudioDecoder =
  | { type: "loaded"; id: number; results: AudioOpenResult[] }
  | { type: "filled"; session: number; frames: number }
  /** A source's sound failed to decode during a fill: its cuts are silent from there on. */
  | { type: "source-error"; source: number; message: string }
  | { type: "error"; id?: number; session?: number; message: string };

/** One lane to fill: its ring and its cuts (in timeline order, never overlapping). */
export interface LaneFill {
  ring: SharedArrayBuffer;
  capacity: number;
  cuts: (AudioCut & { stream?: number })[];
}

interface OpenAudio {
  input: Input;
  tracks: InputAudioTrack[];
  /** One sink per stream, made on first use; null for a stream at a rate we cannot play. */
  sinks: Map<number, StreamSink | null>;
  /** Timestamp of the first video frame, in seconds: source time 0. */
  origin: number;
}

interface StreamSink {
  sink: AudioSampleSink;
  rate: number;
}

/** Source samples on the 48 kHz grid, loaded forward: what the cut writers read. */
interface Reader extends SampleSource {
  /** Loads source samples [from, to) (48 kHz indices from source time 0). */
  ensure(from: number, to: number): Promise<void>;
  close(): void;
}

const FULL_RING_WAIT_MS = 10;
const RATE = OUTPUT_SAMPLE_RATE;
/** Flicks per output sample at 48 kHz: a whole number, so timeline samples convert exactly. */
const FLICKS_PER_SAMPLE = 14_700;
/** Samples rendered at a time for a cut at another speed or rate. */
const TIMED_CHUNK = 1024;

/**
 * Source samples of one stream at its own rate, decoded forward and kept in a window: `ensure`
 * loads up to a sample and drops what is before another; `read` copies out, silence outside
 * [lo, hi) and outside the file.
 */
class StreamReader implements Reader {
  private planes: Float32Array[];
  /** Source sample of planes[c][0], and how many are loaded. */
  private first = 0;
  private count = 0;
  private iterator: AsyncIterator<AudioSample> | null = null;
  private ended = false;

  constructor(
    private readonly sink: AudioSampleSink,
    private readonly origin: number,
    private readonly channels: number,
    private readonly lo: number,
    private readonly hi: number,
    /** The stream's own rate: indices here count its samples. */
    private readonly rate: number = RATE,
  ) {
    this.planes = Array.from({ length: channels }, () => new Float32Array(rate));
  }

  /** Loads source samples up to `to` (within [lo, hi)), dropping those before `from`. */
  async ensure(from: number, to: number): Promise<void> {
    const start = Math.max(this.lo, from);
    const end = Math.min(this.hi, to);
    if (end <= start) return;
    if (this.iterator === null || start < this.first) {
      await this.iterator?.return?.();
      this.iterator = this.sink.samples(this.origin + start / this.rate)[Symbol.asyncIterator]();
      this.first = start;
      this.count = 0;
      this.ended = false;
    } else if (start > this.first) {
      const drop = Math.min(this.count, start - this.first);
      for (const plane of this.planes) plane.copyWithin(0, drop, this.count);
      this.first += drop;
      this.count -= drop;
    }
    while (!this.ended && this.first + this.count < end) {
      const next = await this.iterator.next();
      if (next.done) {
        this.ended = true;
        break;
      }
      const sample = next.value;
      try {
        if (sample.sampleRate !== this.rate)
          throw new Error(
            `The sound decodes at ${sample.sampleRate} Hz, not the ${this.rate} Hz its file states`,
          );
        const at = Math.round((sample.timestamp - this.origin) * this.rate);
        const skip = Math.max(0, this.first + this.count - at);
        const take = sample.numberOfFrames - skip;
        if (take <= 0) continue;
        // A gap in the stream is silence.
        const gap = Math.max(0, at - (this.first + this.count));
        this.reserve(this.count + gap + take);
        for (const plane of this.planes) plane.fill(0, this.count, this.count + gap);
        this.count += gap;
        this.planes.forEach((plane, c) =>
          sample.copyTo(plane.subarray(this.count, this.count + take), {
            planeIndex: Math.min(c, sample.numberOfChannels - 1),
            format: "f32-planar",
            frameOffset: skip,
            frameCount: take,
          }),
        );
        this.count += take;
      } finally {
        sample.close();
      }
    }
  }

  private reserve(length: number): void {
    if (length <= (this.planes[0]?.length ?? 0)) return;
    this.planes = this.planes.map((plane) => {
      const grown = new Float32Array(Math.max(length, plane.length * 2));
      grown.set(plane.subarray(0, this.count));
      return grown;
    });
  }

  read(start: number, out: Float32Array[], length: number): void {
    for (let c = 0; c < out.length; c++) {
      const target = out[c] as Float32Array;
      const plane = this.planes[Math.min(c, this.channels - 1)] as Float32Array;
      for (let i = 0; i < length; i++) {
        const s = start + i;
        target[i] =
          s >= this.lo && s < this.hi && s >= this.first && s < this.first + this.count
            ? (plane[s - this.first] as number)
            : 0;
      }
    }
  }

  close(): void {
    void this.iterator?.return?.();
  }
}

/** Resamplers by source rate and channels; shared, since `render` runs start to end at once. */
const resamplers = new Map<string, Resampler>();

function resamplerFor(rate: number, channels: number): Resampler {
  const key = `${rate}:${channels}`;
  let resampler = resamplers.get(key);
  if (!resampler) {
    resampler = new Resampler(rate, RATE, channels);
    resamplers.set(key, resampler);
  }
  return resampler;
}

/** A stream at another rate, read on the 48 kHz grid through a resampler. */
class ResampledReader implements Reader {
  private readonly source: ResampledSource;

  constructor(
    private readonly native: StreamReader,
    resampler: Resampler,
    lo: number,
    hi: number,
  ) {
    this.source = new ResampledSource(native, resampler, lo, hi);
  }

  async ensure(from: number, to: number): Promise<void> {
    const span = this.source.nativeSpan(from, to);
    if (span) await this.native.ensure(span.lo, span.hi);
  }

  read(start: number, out: Float32Array[], length: number): void {
    this.source.read(start, out, length);
  }

  close(): void {
    this.native.close();
  }
}

/**
 * Reads a stream on the 48 kHz grid, source samples [lo, hi) (48 kHz indices from source time
 * 0), silence outside them; resampled when the stream has another rate.
 */
function makeReader(
  stream: StreamSink,
  origin: number,
  channels: number,
  lo: number,
  hi: number,
  reverse?: Flicks,
): Reader {
  if (reverse !== undefined) {
    const last = toFrames(reverse, RATE);
    const from = Math.max(0, last - hi - WARM_UP);
    const forward = makeReader(stream, origin, channels, from, last - lo);
    return new ReversedReader(forward, last, channels, lo, hi);
  }
  if (stream.rate === RATE) return new StreamReader(stream.sink, origin, channels, lo, hi);
  const resampler = resamplerFor(stream.rate, channels);
  // The native samples the filter reads around the span.
  const nativeLo = resampler.span(lo, 1).lo;
  const nativeHi = resampler.span(Math.max(lo, hi - 1), 1).hi;
  const native = new StreamReader(stream.sink, origin, channels, nativeLo, nativeHi, stream.rate);
  return new ResampledReader(native, resampler, lo, hi);
}

/** Samples of one block read backwards: one second. */
const REVERSE_BLOCK = RATE;
/** Decoded before each block and thrown away: codecs whose frames overlap need a run-up. */
const WARM_UP = 4096;

/**
 * Another reader's samples in reverse: sample n here is its sample `last - 1 - n`. Blocks sit on
 * a fixed grid of the source, so a sample is the same wherever reading began.
 */
class ReversedReader implements Reader {
  private readonly blocks = new Map<number, Float32Array[]>();

  constructor(
    private readonly forward: Reader,
    private readonly last: number,
    private readonly channels: number,
    private readonly lo: number,
    private readonly hi: number,
  ) {}

  async ensure(from: number, to: number): Promise<void> {
    const start = Math.max(this.lo, from);
    const end = Math.min(this.hi, to);
    if (end <= start) return;
    const highest = Math.floor((this.last - 1 - start) / REVERSE_BLOCK);
    const lowest = Math.floor((this.last - end) / REVERSE_BLOCK);
    for (const k of [...this.blocks.keys()]) if (k > highest || k < lowest) this.blocks.delete(k);
    for (let k = highest; k >= lowest; k--) {
      if (this.blocks.has(k)) continue;
      const at = k * REVERSE_BLOCK;
      await this.forward.ensure(at - WARM_UP, at + REVERSE_BLOCK);
      const planes = Array.from({ length: this.channels }, () => new Float32Array(REVERSE_BLOCK));
      this.forward.read(at, planes, REVERSE_BLOCK);
      this.blocks.set(k, planes);
    }
  }

  read(start: number, out: Float32Array[], length: number): void {
    for (let i = 0; i < length; i++) {
      const n = start + i;
      const s = this.last - 1 - n;
      const planes =
        n >= this.lo && n < this.hi ? this.blocks.get(Math.floor(s / REVERSE_BLOCK)) : undefined;
      const at = s - Math.floor(s / REVERSE_BLOCK) * REVERSE_BLOCK;
      for (let c = 0; c < out.length; c++)
        (out[c] as Float32Array)[i] = planes
          ? ((planes[Math.min(c, this.channels - 1)] as Float32Array)[at] as number)
          : 0;
    }
  }

  close(): void {
    this.forward.close();
  }
}

const errorText = (error: unknown) =>
  error instanceof Error ? error.message || error.name : String(error);

async function openAudio(
  input: MediaInput,
): Promise<{ result: AudioOpenResult; audio: OpenAudio | null }> {
  const source = input instanceof Blob ? new BlobSource(input) : new UrlSource(input.url);
  const media = new Input({ source, formats: ALL_FORMATS });
  const fail = (result: AudioOpenResult) => {
    media.dispose();
    return { result, audio: null };
  };
  try {
    const track = await media.getPrimaryAudioTrack();
    if (!track) return fail({ ok: false, reason: "no-audio-track" });
    const codec = await track.getCodec();
    if (!(await track.canDecode())) return fail({ ok: false, reason: "unsupported-codec", codec });
    const sampleRate = await track.getSampleRate();
    if (!playableRate(sampleRate))
      return fail({ ok: false, reason: "unsupported-sample-rate", sampleRate });
    const video = await media.getPrimaryVideoTrack();
    // Without video, source time 0 is the sound's time 0: samples before it (an MP3's or AAC's
    // encoder priming, stamped at negative times) are not part of the sound.
    const origin = video
      ? await video.getFirstTimestamp()
      : Math.max(0, await track.getFirstTimestamp());
    const channels = Math.min(2, await track.getNumberOfChannels());
    const tracks = await media.getAudioTracks();
    return {
      result: { ok: true, sampleRate, channels, codec },
      audio: { input: media, tracks, sinks: new Map(), origin },
    };
  } catch (error) {
    if (error instanceof UnsupportedInputFormatError)
      return fail({ ok: false, reason: "unsupported-format" });
    media.dispose();
    throw error;
  }
}

export function serveAudioDecoder(endpoint: Endpoint): void {
  let sources: (OpenAudio | null)[] = [];
  let current = 0;

  const post = (message: FromAudioDecoder) => endpoint.postMessage(message, []);
  const wait = () => new Promise((resolve) => setTimeout(resolve, FULL_RING_WAIT_MS));

  async function load(inputs: MediaInput[]): Promise<AudioOpenResult[]> {
    current = 0;
    for (const audio of sources) audio?.input.dispose();
    sources = [];
    failed = new Set();
    const results: AudioOpenResult[] = [];
    for (const input of inputs) {
      // A file that can no longer be read (a proxy deleted from the project folder, decision
      // 0048) has no sound for us; it must not keep every other file silent.
      const { result, audio } = await openAudio(input).catch(() => ({
        result: { ok: false, reason: "unsupported-format" } as const,
        audio: null,
      }));
      results.push(result);
      sources.push(audio);
    }
    return results;
  }

  /** Writes all of `planes` into the ring, waiting while it is full. False if cancelled. */
  async function writeAll(
    ring: AudioRing,
    planes: Float32Array[],
    frames: number,
    session: number,
  ) {
    let done = 0;
    while (done < frames) {
      if (current !== session) return false;
      const wrote = ring.write(planes, done, frames - done);
      done += wrote;
      written.set(ring, (written.get(ring) ?? 0) + wrote);
      if (done < frames) await wait();
    }
    return true;
  }

  async function writeSilence(ring: AudioRing, frames: number, session: number) {
    let done = 0;
    while (done < frames) {
      if (current !== session) return false;
      const wrote = ring.writeSilence(frames - done);
      done += wrote;
      written.set(ring, (written.get(ring) ?? 0) + wrote);
      if (done < frames) await wait();
    }
    return true;
  }

  /** Samples written into each ring, so a cut that fails mid-way is finished with silence. */
  const written = new WeakMap<AudioRing, number>();
  /** Sources whose decode failure was reported since they were loaded. */
  let failed = new Set<number>();

  /** Writes a cut's samples; on a decode failure it reports it, and the rest of the cut is silence. */
  async function writeCut(
    ring: AudioRing,
    cut: LaneFill["cuts"][number],
    range: CutFrames,
    session: number,
  ): Promise<boolean> {
    const audio = sources[cut.source];
    if (!audio) return writeSilence(ring, range.count, session);
    const before = written.get(ring) ?? 0;
    try {
      return cut.timing
        ? await writeTimed(ring, audio, cut, range.timelineStart, range.count, session)
        : await writeRange(ring, audio, cut, range.sourceStart, range.count, session);
    } catch (error) {
      if (current !== session) return false;
      if (!failed.has(cut.source)) {
        failed.add(cut.source);
        post({ type: "source-error", source: cut.source, message: errorText(error) });
      }
      const done = (written.get(ring) ?? 0) - before;
      return writeSilence(ring, Math.max(0, range.count - done), session);
    }
  }

  /** The sink of a file's stream `stream` (the first when there is no such stream). */
  function sinkOf(audio: OpenAudio, stream: number): StreamSink | null {
    const index = stream < audio.tracks.length ? stream : 0;
    let sink = audio.sinks.get(index);
    if (sink === undefined) {
      const track = audio.tracks[index];
      sink =
        track && playableRate(track.sampleRate)
          ? { sink: new AudioSampleSink(track), rate: track.sampleRate }
          : null;
      audio.sinks.set(index, sink);
    }
    return sink;
  }

  /**
   * Writes exactly `count` samples of `audio` starting at source sample `start`. Missing audio
   * (before the track starts or after it ends, or a stream we cannot play) is silence. False if
   * cancelled.
   */
  async function writeRange(
    ring: AudioRing,
    audio: OpenAudio,
    cut: LaneFill["cuts"][number],
    start: number,
    count: number,
    session: number,
  ) {
    const stream = sinkOf(audio, cut.stream ?? 0);
    if (!stream) return writeSilence(ring, count, session);
    if (stream.rate !== RATE || cut.reverse !== undefined)
      return writeRead(ring, audio, stream, cut.reverse, start, count, session);
    const sink = stream.sink;
    let next = start;
    const end = start + count;
    for await (const sample of sink.samples(audio.origin + start / RATE)) {
      try {
        if (current !== session) return false;
        if (sample.sampleRate !== RATE)
          throw new Error(
            `The sound decodes at ${sample.sampleRate} Hz, not the ${RATE} Hz its file states`,
          );
        const first = Math.round((sample.timestamp - audio.origin) * RATE);
        if (first > next) {
          const gap = Math.min(first, end) - next;
          if (!(await writeSilence(ring, gap, session))) return false;
          next += gap;
        }
        if (next >= end) break;
        const skip = next - first;
        const take = Math.min(sample.numberOfFrames - skip, end - next);
        if (take <= 0) continue;
        const planes = Array.from({ length: ring.channels }, (_, c) => {
          const plane = new Float32Array(take);
          const planeIndex = Math.min(c, sample.numberOfChannels - 1);
          sample.copyTo(plane, {
            planeIndex,
            format: "f32-planar",
            frameOffset: skip,
            frameCount: take,
          });
          return plane;
        });
        if (!(await writeAll(ring, planes, take, session))) return false;
        next += take;
        if (next >= end) break;
      } finally {
        sample.close();
      }
    }
    return next < end ? writeSilence(ring, end - next, session) : true;
  }

  /**
   * Writes `count` samples of a stream at another rate, or read backwards, from source sample
   * `start` (on the 48 kHz grid) through a reader. False if cancelled.
   */
  async function writeRead(
    ring: AudioRing,
    audio: OpenAudio,
    stream: StreamSink,
    reverse: Flicks | undefined,
    start: number,
    count: number,
    session: number,
  ) {
    const end = start + count;
    const reader = makeReader(stream, audio.origin, ring.channels, start, end, reverse);
    const planes = Array.from({ length: ring.channels }, () => new Float32Array(TIMED_CHUNK));
    try {
      for (let k = start; k < start + count; k += TIMED_CHUNK) {
        const n = Math.min(TIMED_CHUNK, start + count - k);
        await reader.ensure(k, k + n);
        if (current !== session) return false;
        reader.read(k, planes, n);
        if (!(await writeAll(ring, planes, n, session))) return false;
      }
      return true;
    } finally {
      reader.close();
    }
  }

  /**
   * Writes `count` timeline samples from `first` of a cut at another speed, rendered through its
   * time map. False if cancelled.
   */
  async function writeTimed(
    ring: AudioRing,
    audio: OpenAudio,
    cut: LaneFill["cuts"][number],
    first: number,
    count: number,
    session: number,
  ) {
    const timing = cut.timing;
    const stream = sinkOf(audio, cut.stream ?? 0);
    if (!stream || !timing) return writeSilence(ring, count, session);
    const position = (k: number) =>
      (cut.in + sourceOffset(timing, k * FLICKS_PER_SAMPLE - cut.start)) / FLICKS_PER_SAMPLE;
    const renderer =
      cut.keepPitch === false
        ? new Varispeed(position, ring.channels)
        : new TimeStretch(position, ring.channels, toFrames(cut.start, RATE));
    const reader = makeReader(
      stream,
      audio.origin,
      ring.channels,
      toFrames(cut.in, RATE),
      toFrames(cut.out, RATE),
      cut.reverse,
    );
    const planes = Array.from({ length: ring.channels }, () => new Float32Array(TIMED_CHUNK));
    try {
      for (let k = first; k < first + count; k += TIMED_CHUNK) {
        const n = Math.min(TIMED_CHUNK, first + count - k);
        const { lo, hi } = renderer.span(k, n);
        await reader.ensure(lo, hi);
        if (current !== session) return false;
        renderer.render(reader, k, n, planes);
        if (!(await writeAll(ring, planes, n, session))) return false;
      }
      return true;
    } finally {
      reader.close();
    }
  }

  /** Fills one lane; returns the samples written. */
  async function fillLane(
    session: number,
    ring: AudioRing,
    from: Flicks,
    cuts: LaneFill["cuts"],
  ): Promise<number> {
    const sorted = [...cuts].sort((a, b) => a.start - b.start);
    let next = toFrames(from, RATE); // next timeline sample the ring expects
    const begin = next;
    for (const cut of sorted) {
      const range = cutFrames(cut, from, RATE);
      if (!range) continue;
      if (
        range.timelineStart > next &&
        !(await writeSilence(ring, range.timelineStart - next, session))
      )
        break;
      next = range.timelineStart;
      const ok = await writeCut(ring, cut, range, session);
      if (!ok) return next - begin;
      next += range.count;
    }
    if (current === session) ring.markComplete();
    return next - begin;
  }

  /** Fills every lane side by side; returns the most samples any lane wrote. */
  async function fill(session: number, from: Flicks, lanes: LaneFill[]): Promise<number> {
    const written = await Promise.all(
      lanes.map((lane) =>
        fillLane(session, new AudioRing(lane.ring, LANE_CHANNELS, lane.capacity), from, lane.cuts),
      ),
    );
    return Math.max(0, ...written);
  }

  endpoint.onmessage = (event: MessageEvent<ToAudioDecoder>) => {
    const message = event.data;
    switch (message.type) {
      case "load":
        load(message.sources).then(
          (results) => post({ type: "loaded", id: message.id, results }),
          (error: unknown) => post({ type: "error", id: message.id, message: String(error) }),
        );
        return;
      case "fill": {
        current = message.session;
        fill(message.session, message.from, message.lanes).then(
          (frames) => post({ type: "filled", session: message.session, frames }),
          (error: unknown) =>
            post({ type: "error", session: message.session, message: String(error) }),
        );
        return;
      }
      case "stop":
        current = 0;
        return;
    }
  };
}
