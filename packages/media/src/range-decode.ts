// Decodes a range of frames for playback, driving VideoDecoder directly.
//
// Two things mediabunny's sample iterator cannot do, both needed to prepare upcoming cuts
// without disturbing the picture on screen (measured in S0.5):
// - Pacing. Feeding a hardware decoder a burst of 4K frames stalls the browser's GPU thread for
//   12-70 ms, which delays display refreshes and drops frames. Submitting one frame every 8 ms
//   per decoder causes no stall, even with three decoders working at once.
// - Skipping. Frames before the first wanted frame that nothing references (H.264 nal_ref_idc 0)
//   are not decoded at all, as in exact seek.

import type { EncodedPacket, EncodedPacketSink } from "mediabunny";
import { avcLengthSize, isNonReferenceAvc } from "./nal";

export interface RangeDecodeOptions {
  packets: EncodedPacketSink;
  config: VideoDecoderConfig;
  codec: string;
  /** Container time of the first wanted frame: the frame showing at this time is the first sent. */
  from: number;
  /** Container time where the range ends (exclusive). */
  end: number;
  /**
   * Minimum time between decode submissions, in ms, read before each one (it may change). 0
   * decodes as fast as the decoder allows.
   */
  pace: () => number;
  cancelled: () => boolean;
  /**
   * Receives each wanted frame in presentation order, with its exact container timestamp and
   * duration in seconds, and takes ownership of it. Resolves false to stop decoding.
   * `decodeMs` is how long the decoder took from the frame's submission to its output.
   */
  deliver: (
    frame: VideoFrame,
    timestamp: number,
    duration: number,
    decodeMs: number,
  ) => Promise<boolean>;
}

/** Decode requests allowed to wait inside the decoder plus frames waiting to be delivered. */
const MAX_AHEAD = 4;
/** Packets past the end are still fed for this long, so reordered frames before it come out. */
const REORDER_MARGIN_SECONDS = 0.25;

export async function decodeRange(options: RangeDecodeOptions): Promise<number> {
  const { packets, config, codec, from, end, cancelled } = options;
  const first = await packets.getPacket(from, { metadataOnly: true });
  const key = await packets.getKeyPacket(from);
  if (!first || !key || cancelled()) return 0;

  const description = config.description;
  const avcC =
    codec === "avc" && description
      ? ArrayBuffer.isView(description)
        ? new Uint8Array(description.buffer, description.byteOffset, description.byteLength)
        : new Uint8Array(description)
      : null;
  const lengthSize = avcC ? avcLengthSize(avcC) : null;

  // Output arrives in presentation order; keep only frames in [first, end).
  const lowest = first.timestamp * 1e6 - 1;
  const highest = end * 1e6 - 1;
  return feedDecoder(options, {
    // packets() preloads ahead of the consumer; fetching one packet at a time instead left the
    // decoder waiting on cold byte-range reads for up to ~180 ms in the S0.5 stress run.
    source: packets.packets(key),
    wanted: (timestamp) => timestamp >= lowest && timestamp <= highest,
    ends: (packet) =>
      packet.timestamp >= end + REORDER_MARGIN_SECONDS ||
      (packet.type === "key" && packet.timestamp >= end),
    skips: (packet) =>
      lengthSize !== null &&
      packet.type === "delta" &&
      packet.timestamp < first.timestamp &&
      isNonReferenceAvc(packet.data, lengthSize),
  });
}

export interface DecoderFeed {
  /** Packets in the order they are decoded. */
  source: AsyncIterable<EncodedPacket>;
  /** Whether the frame with this timestamp (whole microseconds) is delivered. */
  wanted: (timestamp: number) => boolean;
  ends: (packet: EncodedPacket) => boolean;
  skips: (packet: EncodedPacket) => boolean;
}

/** Feeds one decoder from `feed`, paced and with back-pressure; how many frames it delivered. */
export async function feedDecoder(
  options: Pick<RangeDecodeOptions, "config" | "pace" | "cancelled" | "deliver">,
  feed: DecoderFeed,
): Promise<number> {
  const { config, pace, cancelled, deliver } = options;
  const ready: VideoFrame[] = [];
  // Frame timestamps are whole microseconds; map them back to the exact packet times.
  const exact = new Map<number, { timestamp: number; duration: number }>();
  // When each frame was submitted and came out (performance.now()), for the decode time.
  const submitted = new Map<number, number>();
  const output = new Map<number, number>();
  let failure: unknown = null;
  let wake: (() => void) | null = null;
  const notify = () => {
    wake?.();
    wake = null;
  };
  /** Waits for decoder output, a dequeue or an error; at most 50 ms so cancellation is seen. */
  const nextEvent = () =>
    new Promise<void>((resolve) => {
      wake = resolve;
      setTimeout(resolve, 50);
    });
  const decoder = new VideoDecoder({
    output: (frame) => {
      if (!feed.wanted(frame.timestamp)) {
        submitted.delete(frame.timestamp);
        frame.close();
      } else {
        output.set(frame.timestamp, performance.now());
        ready.push(frame);
      }
      notify();
    },
    error: (error) => {
      failure = error;
      notify();
    },
  });
  decoder.addEventListener("dequeue", notify);

  let delivered = 0;
  let stopped = false;
  /** Sends every ready frame. False when the receiver asked to stop. */
  const drain = async () => {
    while (ready.length > 0 && !stopped) {
      const frame = ready.shift() as VideoFrame;
      const time = exact.get(frame.timestamp);
      exact.delete(frame.timestamp);
      const decodeMs = (output.get(frame.timestamp) ?? 0) - (submitted.get(frame.timestamp) ?? 0);
      output.delete(frame.timestamp);
      submitted.delete(frame.timestamp);
      if (cancelled()) {
        frame.close();
        stopped = true;
        return false;
      }
      // deliver owns the frame from here, whatever it returns.
      const ok = await deliver(
        frame,
        time?.timestamp ?? frame.timestamp / 1e6,
        time?.duration ?? (frame.duration ?? 0) / 1e6,
        Math.max(0, decodeMs),
      );
      if (!ok) {
        stopped = true;
        return false;
      }
      delivered++;
    }
    return !stopped;
  };
  const waitForRoom = async () => {
    while (!stopped && !failure && ready.length + decoder.decodeQueueSize >= MAX_AHEAD) {
      if (ready.length > 0) {
        if (!(await drain())) return;
      } else {
        await nextEvent();
      }
    }
  };

  try {
    decoder.configure(config);
    let lastSubmit = -Infinity;
    for await (const packet of feed.source) {
      if (cancelled() || stopped || failure) break;
      if (feed.ends(packet)) break;
      if (!feed.skips(packet)) {
        await waitForRoom();
        if (stopped || cancelled()) break;
        const wait = lastSubmit + pace() - performance.now();
        if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
        const chunk = packet.toEncodedVideoChunk();
        exact.set(chunk.timestamp, { timestamp: packet.timestamp, duration: packet.duration });
        decoder.decode(chunk);
        lastSubmit = performance.now();
        submitted.set(chunk.timestamp, lastSubmit);
      }
      if (ready.length > 0 && !(await drain())) break;
    }
    if (!stopped && !cancelled() && !failure) {
      // Keep delivering while flushing. The decoder has a fixed pool of output surfaces; frames
      // held by the receiver and frames waiting here use them up, so a flush awaited before
      // delivering can wait forever for the receiver to let go.
      let flushed = false;
      decoder.flush().then(
        () => {
          flushed = true;
          notify();
        },
        (error: unknown) => {
          failure ??= error;
          notify();
        },
      );
      while ((!flushed || ready.length > 0) && !failure && !stopped && !cancelled()) {
        if (ready.length > 0) {
          if (!(await drain())) break;
        } else {
          await nextEvent();
        }
      }
    }
    if (failure) throw failure;
    return delivered;
  } finally {
    if (decoder.state !== "closed") decoder.close();
    for (const frame of ready.splice(0)) frame.close();
  }
}
