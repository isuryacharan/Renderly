// Waveform peaks (S2.4): the loudest sample of every slice of a file's sound, computed by decoding
// the audio as a stream (never the whole track in memory) and handed over in chunks as it goes, so
// a long file's waveform appears progressively.
//
// Time 0 is the first video frame, as everywhere in @renderly/media and in the audio decoder, so
// peaks line up with what plays. Each peak is the largest magnitude across channels, 0 to 255.

import { ALL_FORMATS, AudioSampleSink, BlobSource, Input, type InputAudioTrack } from "mediabunny";

/** Peaks per second of sound. */
export const PEAKS_PER_SECOND = 200;

export interface PeaksChunk {
  /** Index of the first peak in `peaks`. */
  start: number;
  peaks: Uint8Array;
}

export interface PeaksResult {
  /** Peaks in the whole file (its length at PEAKS_PER_SECOND); 0 when it has no sound. */
  length: number;
}

/**
 * Decodes `file`'s audio stream `stream` (the first when there is no such stream) and reports its
 * peaks in chunks of about `chunkSeconds` of sound. Stops early when `cancelled` returns true.
 */
export async function computePeaks(
  file: Blob,
  onChunk: (chunk: PeaksChunk) => void,
  options: { stream?: number; chunkSeconds?: number; cancelled?: () => boolean } = {},
): Promise<PeaksResult> {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    const tracks = await input.getAudioTracks();
    const track: InputAudioTrack | undefined = tracks[options.stream ?? 0] ?? tracks[0];
    if (!track || !(await track.canDecode())) return { length: 0 };
    const video = await input.getPrimaryVideoTrack();
    // Without video, time 0 is the sound's own: encoder priming at negative times is skipped.
    const origin = video
      ? await video.getFirstTimestamp()
      : Math.max(0, await track.getFirstTimestamp());
    const end = await input.computeDuration();
    const length = Math.max(0, Math.ceil((end - origin) * PEAKS_PER_SECOND));
    const per = Math.max(1, Math.round((options.chunkSeconds ?? 10) * PEAKS_PER_SECOND));
    let chunk = new Uint8Array(per);
    let chunkStart = 0;
    let plane = new Float32Array(0);
    let loudest = new Float32Array(0);
    const flush = (upTo: number) => {
      // Hands over every whole chunk before peak `upTo`.
      while (upTo >= chunkStart + per) {
        onChunk({ start: chunkStart, peaks: chunk });
        chunkStart += per;
        chunk = new Uint8Array(per);
      }
    };
    const sink = new AudioSampleSink(track);
    for await (const sample of sink.samples()) {
      try {
        if (options.cancelled?.()) break;
        const rate = sample.sampleRate;
        const frames = sample.numberOfFrames;
        const first = (sample.timestamp - origin) * rate; // in samples from source time 0
        if (plane.length < frames) {
          plane = new Float32Array(frames);
          loudest = new Float32Array(frames);
        }
        // The loudest channel of each sample, then one pass over the samples.
        loudest.fill(0, 0, frames);
        for (let c = 0; c < sample.numberOfChannels; c++) {
          sample.copyTo(plane, { planeIndex: c, format: "f32-planar", frameCount: frames });
          for (let i = 0; i < frames; i++)
            loudest[i] = Math.max(loudest[i] ?? 0, Math.abs(plane[i] ?? 0));
        }
        for (let i = 0; i < frames; i++) {
          const at = Math.floor(((first + i) * PEAKS_PER_SECOND) / rate);
          if (at < chunkStart || at >= length) continue;
          flush(at);
          const k = at - chunkStart;
          const v = Math.min(255, Math.round((loudest[i] ?? 0) * 255));
          if (v > (chunk[k] ?? 0)) chunk[k] = v;
        }
      } finally {
        sample.close();
      }
    }
    // The last, partial chunk.
    if (chunkStart < length)
      onChunk({ start: chunkStart, peaks: chunk.subarray(0, length - chunkStart) });
    return { length };
  } finally {
    input.dispose();
  }
}
