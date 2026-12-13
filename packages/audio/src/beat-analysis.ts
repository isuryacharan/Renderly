// What beat detection (S8.4, decision 0050) and speech detection (S8.3, decision 0053) give back,
// and reading a file's sound for them. The results are plain JSON on the source's own time, so
// they can be kept in the analysis cache and read by anything that needs them: clip markers and
// ducking now, audio to keyframes later.

import { FLICKS_PER_SECOND } from "@renderly/core";
import { ALL_FORMATS, AudioSampleSink, BlobSource, Input } from "mediabunny";
import { BEATS_REVISION, BeatDetector } from "./beats";
import { SPEECH_REVISION, SpeechDetector } from "./speech";

export interface SourceBeat {
  /** Flicks of source time (0 is the first video frame, or the sound's start without video). */
  t: number;
  /** 0 to 1: how strong the attack at the beat is. */
  strength: number;
}

export interface BeatAnalysis {
  beats: SourceBeat[];
  /** Beats a minute (the median spacing), 0 when no steady beat was found. */
  tempo: number;
  /** 0 to 1: how clear the pulse is. */
  clarity: number;
}

/** What made a result, for the analysis cache's key. */
export const BEATS_MODEL = { id: "renderly-beats", revision: BEATS_REVISION };

export interface SpeechAnalysis {
  /** When somebody speaks, in order, in flicks of source time. */
  spans: { from: number; to: number }[];
}

/** What made a result, for the analysis cache's key. */
export const SPEECH_MODEL = { id: "renderly-speech-activity", revision: SPEECH_REVISION };

export class AnalysisCancelled extends Error {}

interface ReadOptions {
  stream?: number;
  cancelled?: () => boolean;
  report?: (done: number, total: number) => void;
}

/** What listens to a file: told the rate first, then the whole sound in order, mixed to mono. */
interface Listener {
  push(samples: Float32Array, count?: number): void;
}

/**
 * Plays `file`'s audio stream `stream` (the first when there is no such stream) to a listener,
 * decoding it as a stream, from source time 0. `report` gets seconds done of seconds in all.
 * Null when the file holds no sound at all.
 */
async function listen<T extends Listener>(
  file: Blob,
  make: (rate: number) => T,
  options: ReadOptions,
): Promise<T | null> {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    const tracks = await input.getAudioTracks();
    const track = tracks[options.stream ?? 0] ?? tracks[0];
    if (!track || !(await track.canDecode())) throw new Error("This sound cannot be read here.");
    const video = await input.getPrimaryVideoTrack();
    const origin = video
      ? await video.getFirstTimestamp()
      : Math.max(0, await track.getFirstTimestamp());
    const total = Math.max(0, (await input.computeDuration()) - origin);
    let detector: T | null = null;
    let rate = 0;
    /** Samples given to the detector; its time 0 is source time 0. */
    let given = 0;
    let plane = new Float32Array(0);
    let mono = new Float32Array(0);
    for await (const sample of new AudioSampleSink(track).samples()) {
      try {
        if (options.cancelled?.()) throw new AnalysisCancelled();
        if (!detector) {
          rate = sample.sampleRate;
          detector = make(rate);
        }
        // A file that changes rate part-way is not read past the change.
        if (sample.sampleRate !== rate) break;
        const frames = sample.numberOfFrames;
        if (plane.length < frames) {
          plane = new Float32Array(frames);
          mono = new Float32Array(frames);
        }
        mono.fill(0, 0, frames);
        for (let c = 0; c < sample.numberOfChannels; c++) {
          sample.copyTo(plane, { planeIndex: c, format: "f32-planar", frameCount: frames });
          for (let i = 0; i < frames; i++)
            mono[i] = (mono[i] as number) + (plane[i] as number) / sample.numberOfChannels;
        }
        let first = Math.round((sample.timestamp - origin) * rate);
        // Timestamps rounded to milliseconds wobble by a few samples: that is not a gap.
        if (Math.abs(first - given) < rate / 200) first = given;
        // A real gap is silence, a second at a time.
        const silence = new Float32Array(Math.min(rate, Math.max(0, first - given)));
        while (given < first) {
          const count = Math.min(silence.length, first - given);
          detector.push(silence, count);
          given += count;
        }
        const skip = Math.min(frames, given - first);
        detector.push(mono.subarray(skip, frames));
        given += frames - skip;
        options.report?.(Math.min(total, given / rate), total);
      } finally {
        sample.close();
      }
    }
    return detector;
  } finally {
    input.dispose();
  }
}

/** Finds the beats of a file's sound. */
export async function analyseBeats(file: Blob, options: ReadOptions = {}): Promise<BeatAnalysis> {
  const detector = await listen(file, (rate) => new BeatDetector(rate), options);
  const found = detector?.finish() ?? { beats: [], tempo: 0, clarity: 0 };
  return {
    beats: found.beats.map((b) => ({
      t: Math.round(b.time * FLICKS_PER_SECOND),
      strength: Math.round(b.strength * 1000) / 1000,
    })),
    tempo: Math.round(found.tempo * 100) / 100,
    clarity: Math.round(found.clarity * 1000) / 1000,
  };
}

/** Finds when somebody speaks in a file's sound. */
export async function analyseSpeech(
  file: Blob,
  options: ReadOptions = {},
): Promise<SpeechAnalysis> {
  const detector = await listen(file, (rate) => new SpeechDetector(rate), options);
  return {
    spans: (detector?.finish() ?? []).map((s) => ({
      from: Math.round(s.from * FLICKS_PER_SECOND),
      to: Math.round(s.to * FLICKS_PER_SECOND),
    })),
  };
}
