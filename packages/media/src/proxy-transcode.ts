// The proxy transcode (S9.1, decision 0048): every frame of a video source, in presentation
// order, scaled into the proxy box and encoded as an H.264 keyframe, written to an MP4 through a
// writable file stream. The file is read by range and the output streamed, so nothing holds the
// media (rule 3); each frame is closed as soon as it is drawn.
//
// Frames map exactly: each proxy frame carries its source frame's time since the first frame and
// its duration, in a track whose timescale is the source's own time resolution, so the integers
// the MP4 stores are the source's. The source's rotation is written, not applied: the engine
// turns the proxy as it turns the original.

import {
  ALL_FORMATS,
  BlobSource,
  EncodedPacket,
  EncodedVideoPacketSource,
  Input,
  Mp4OutputFormat,
  Output,
  StreamTarget,
  UrlSource,
  VideoSampleSink,
} from "mediabunny";
import type { MediaInput } from "./protocol";
import { proxyEncoderConfigs, proxySize, type Size } from "./proxy";
import { flicksToSeconds, lookupSeconds, type Flicks } from "./time";

export interface ProxyProgress {
  /** Source frames encoded. */
  done: number;
  /** Source frames in all (from the packet count). */
  total: number;
}

export interface ProxyResult {
  frames: number;
  /** Bytes written. */
  bytes: number;
  size: Size;
  codec: string;
}

export class ProxyCancelled extends Error {
  constructor() {
    super("cancelled");
    this.name = "ProxyCancelled";
  }
}

export interface ProxyOptions {
  report?: (progress: ProxyProgress) => void;
  cancelled?: () => boolean;
  /** While true the transcode waits between frames (the preview plays on a low-spec device). */
  held?: () => boolean;
  /** Stop after this many seconds of the source (benchmarks); the whole file when left out. */
  seconds?: number;
  /**
   * Only the frames showing in this span of source time, in flicks (a reverse copy). The copy's
   * time 0 is `from`: the frame already showing there starts at 0.
   */
  range?: { from: Flicks; to: Flicks };
  /** The box the copy fits within; a proxy's when left out. */
  box?: { long: number; short: number };
  /** Bytes written before the video (an analysis cache entry's header). */
  prefix?: Uint8Array;
}

/** A stream whose positions begin `offset` bytes into `writable`. */
function after(writable: FileSystemWritableFileStream, offset: number): WritableStream {
  return new WritableStream<{ data: Uint8Array<ArrayBuffer>; position: number }>({
    write: ({ data, position }) =>
      writable.write({ type: "write", data, position: position + offset }),
    close: () => writable.close(),
    abort: (reason) => writable.abort(reason),
  });
}

/** Encoder queue depth before the transcode waits: keeps a few frames in flight, no more. */
const MAX_ENCODE_QUEUE = 6;

/**
 * Transcodes `input`'s primary video track into a proxy written to `writable`. The caller closes
 * nothing: the stream is closed on success and aborted on failure or cancel (`ProxyCancelled`).
 */
export async function transcodeProxy(
  input: MediaInput,
  writable: FileSystemWritableFileStream,
  options: ProxyOptions = {},
): Promise<ProxyResult> {
  const cancelled = options.cancelled ?? (() => false);
  const held = options.held ?? (() => false);
  const media = new Input({
    source: input instanceof Blob ? new BlobSource(input) : new UrlSource(input.url),
    formats: ALL_FORMATS,
  });
  let output: Output | null = null;
  let encoder: VideoEncoder | null = null;
  let bytes = 0;
  try {
    const video = await media.getPrimaryVideoTrack();
    if (!video) throw new Error("The file has no video track.");
    if (!(await video.canDecode())) throw new Error("This browser cannot decode the file's video.");
    const coded = { width: await video.getCodedWidth(), height: await video.getCodedHeight() };
    const size = proxySize(coded.width, coded.height, options.box);
    const first = await video.getFirstTimestamp();
    const resolution = await video.getTimeResolution();
    const rotation = await video.getRotation();
    const stats = await video.computePacketStats();
    const fps = stats.averagePacketRate;
    const { range } = options;
    const span = range ? flicksToSeconds(range.to - range.from) : options.seconds;
    const until = span === undefined ? Infinity : first + flicksToSeconds(range?.from ?? 0) + span;
    const total =
      span === undefined
        ? stats.packetCount
        : Math.min(
            stats.packetCount,
            Math.round((stats.packetCount * span) / ((await video.computeDuration()) - first)),
          );

    let config: VideoEncoderConfig | null = null;
    for (const candidate of proxyEncoderConfigs(size, fps)) {
      if ((await VideoEncoder.isConfigSupported(candidate)).supported) {
        config = candidate;
        break;
      }
    }
    if (!config) throw new Error("This browser cannot encode H.264 for proxies.");

    const prefix = options.prefix;
    if (prefix) await writable.write(prefix as Uint8Array<ArrayBuffer>);
    output = new Output({
      format: new Mp4OutputFormat(),
      target: new StreamTarget(
        prefix ? after(writable, prefix.length) : (writable as unknown as WritableStream),
        {
          chunked: true,
        },
      ),
    });
    const source = new EncodedVideoPacketSource("avc");
    // The track's frame-rate metadata sets its timescale (mediabunny takes the denominator of
    // 1/frameRate); the source's own time resolution keeps every timestamp an exact integer.
    output.addVideoTrack(source, {
      rotation,
      ...(Number.isFinite(resolution) && resolution > 0 && resolution <= 1e6
        ? { frameRate: resolution }
        : {}),
    });
    await output.start();

    // Exact times of the frames given to the encoder, in order: all-intra output comes out in
    // the order it went in.
    const times: { timestamp: number; duration: number }[] = [];
    let writing: Promise<void> = Promise.resolve();
    let failure: unknown = null;
    let done = 0;
    encoder = new VideoEncoder({
      output: (chunk, meta) => {
        const time = times.shift();
        if (!time) {
          failure ??= new Error("The encoder gave back more frames than it was given.");
          return;
        }
        bytes += chunk.byteLength;
        const packet = EncodedPacket.fromEncodedChunk(chunk).clone(time);
        writing = writing
          .then(() => source.add(packet, meta))
          .catch((error: unknown) => {
            failure ??= error;
          });
        done++;
        options.report?.({ done, total });
      },
      error: (error) => {
        failure ??= error;
      },
    });
    encoder.configure(config);

    const canvas = new OffscreenCanvas(size.width, size.height);
    const context = canvas.getContext("2d", { alpha: false });
    if (!context) throw new Error("No 2D canvas for scaling.");
    context.imageSmoothingQuality = "high";

    const sink = new VideoSampleSink(video);
    let given = 0;
    /** Container time of the copy's time 0. */
    const zero = first + flicksToSeconds(Math.max(0, range?.from ?? 0));
    for await (const sample of range
      ? sink.samples(lookupSeconds(Math.max(0, range.from), first), until)
      : sink.samples()) {
      try {
        if (failure) throw failure;
        if (cancelled()) throw new ProxyCancelled();
        while (held() && !cancelled()) await new Promise((resolve) => setTimeout(resolve, 50));
        if (cancelled()) throw new ProxyCancelled();
        if (sample.timestamp >= until) break;
        // The coded picture, unturned and unscaled by any metadata, scaled into the proxy.
        const frame = sample.toVideoFrame();
        try {
          context.drawImage(frame, 0, 0, size.width, size.height);
        } finally {
          frame.close();
        }
        const timestamp = Math.max(0, sample.timestamp - zero);
        const duration = sample.timestamp + sample.duration - zero - timestamp;
        times.push({ timestamp, duration });
        const scaled = new VideoFrame(canvas, {
          timestamp: Math.round(timestamp * 1e6),
          duration: Math.round(duration * 1e6),
        });
        try {
          encoder.encode(scaled, { keyFrame: true });
        } finally {
          scaled.close();
        }
        given++;
      } finally {
        sample.close();
      }
      while (encoder.encodeQueueSize > MAX_ENCODE_QUEUE && !failure)
        await new Promise((resolve) => setTimeout(resolve, 1));
    }
    if (cancelled()) throw new ProxyCancelled();
    await encoder.flush();
    // The count was an estimate from the file's rate: the last word is what there was.
    options.report?.({ done, total: done });
    await writing;
    if (failure) throw failure;
    if (given === 0) throw new Error("The file's video has no frames.");
    await output.finalize();
    // StreamTarget closes the writable when the output is finalised.
    return { frames: given, bytes, size, codec: config.codec };
  } catch (error) {
    try {
      if (encoder && encoder.state !== "closed") encoder.close();
    } catch {
      // already closed
    }
    try {
      await output?.cancel();
    } catch {
      // the output may not have started
    }
    try {
      await writable.abort();
    } catch {
      // already closed or aborted
    }
    throw error;
  } finally {
    if (encoder && encoder.state !== "closed") encoder.close();
    media.dispose();
  }
}
