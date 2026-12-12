// Decodes a range of frames backwards (S9.5, decision 0052).
//
// A decoder only runs forwards from a key frame, so the range is cut into stretches, last first:
// each is decoded forwards, its frames copied into memory, and then sent in reverse. Copies,
// because a hardware decoder has a fixed pool of output surfaces: holding more than a few of its
// frames stops it. A stretch holds at most half the byte budget; while one is being sent, the one
// before it is decoded, so the two together stay inside it. A stretch starts at a key frame where
// the budget allows; a group of pictures longer than that is decoded again from its key frame for
// each stretch in it, so long groups cost more than one decode a frame.
//
// Frames come out of the source itself: nothing here loses quality.

import type { EncodedPacket, EncodedPacketSink } from "mediabunny";
import { decodeRange, type RangeDecodeOptions } from "./range-decode";

/** A frame of the file, in presentation order. */
export interface FrameTime {
  timestamp: number;
  duration: number;
  key: boolean;
}

/**
 * The next stretch to decode, given the frames before the last one sent: `groups` reads the group
 * of pictures holding the frame at a time (ascending, up to and including that frame). Returns the
 * frames, ascending, at most `most` of them.
 */
export async function stretchBefore(
  last: number,
  most: number,
  groups: (timestamp: number) => Promise<FrameTime[]>,
): Promise<FrameTime[]> {
  let stretch = await groups(last);
  if (stretch.length > most) return stretch.slice(-most);
  while (stretch.length > 0 && stretch.length < most) {
    const first = stretch[0] as FrameTime;
    const before = await groups(first.timestamp - BEFORE);
    if (before.length === 0 || before.length + stretch.length > most) break;
    stretch = [...before, ...stretch];
  }
  return stretch;
}

/** Just before a frame's start, in seconds: far less than any frame lasts. */
const BEFORE = 1e-6;
/** Bytes of a frame kept as I420 or NV12. */
const frameBytes = (config: VideoDecoderConfig) =>
  Math.max(1, (config.codedWidth ?? 1920) * (config.codedHeight ?? 1080) * 1.5);

/** Bytes a backwards play may hold unless told otherwise. */
export const DEFAULT_HOLD_BYTES = 256 * 1024 * 1024;

/** A frame's copy in memory, closing the original. */
export async function copyFrame(frame: VideoFrame): Promise<VideoFrame> {
  const duration = frame.duration === null ? {} : { duration: frame.duration };
  try {
    if (frame.format) {
      const bytes = new Uint8Array(frame.allocationSize());
      const layout = await frame.copyTo(bytes);
      const rect = frame.visibleRect;
      const init: VideoFrameBufferInit & { transfer: ArrayBuffer[] } = {
        format: frame.format,
        codedWidth: rect?.width ?? frame.codedWidth,
        codedHeight: rect?.height ?? frame.codedHeight,
        displayWidth: frame.displayWidth,
        displayHeight: frame.displayHeight,
        timestamp: frame.timestamp,
        ...duration,
        colorSpace: frame.colorSpace.toJSON(),
        layout,
        transfer: [bytes.buffer],
      };
      return new VideoFrame(bytes, init);
    }
    // A frame whose memory cannot be read out is drawn into a picture instead.
    const picture = await createImageBitmap(frame);
    const copy = new VideoFrame(picture, { timestamp: frame.timestamp, ...duration });
    picture.close();
    return copy;
  } finally {
    frame.close();
  }
}

export interface ReverseDecodeOptions extends Omit<RangeDecodeOptions, "from" | "end"> {
  /** Container time of the first frame sent: the frame showing at this time. */
  from: number;
  /** Frames that end at or before this container time are not sent. */
  until: number;
  /** Sends one frame more than the range asks for, when there is one. */
  extra?: boolean;
  /** Bytes of decoded frames held at most (at least one frame is always held). */
  holdBytes?: number;
}

interface Held {
  frame: VideoFrame;
  timestamp: number;
  duration: number;
  decodeMs: number;
}

export async function decodeReverse(options: ReverseDecodeOptions): Promise<number> {
  const { packets, config, until, cancelled, deliver } = options;
  const most = Math.max(
    1,
    Math.floor((options.holdBytes ?? DEFAULT_HOLD_BYTES) / 2 / frameBytes(config)),
  );
  let groupKey = NaN;
  let group: FrameTime[] = [];
  const groups = async (timestamp: number): Promise<FrameTime[]> => {
    const key = await packets.getKeyPacket(timestamp, { metadataOnly: true });
    if (!key) return [];
    if (key.timestamp !== groupKey) {
      group = await groupOf(packets, key);
      groupKey = key.timestamp;
    }
    return group.filter((f) => f.timestamp <= timestamp);
  };

  const first = await packets.getPacket(options.from, { metadataOnly: true });
  if (!first) return 0;
  let last = first.timestamp;
  let ended = false;
  let wantsExtra = options.extra === true;
  let held = new Set<Held[]>();

  /** Decodes the stretch before the last one; null when there is nothing left. */
  const next = async (): Promise<Held[] | null> => {
    if (ended || cancelled()) return null;
    const all = await stretchBefore(last, most, groups);
    let wanted = all.filter((f) => f.timestamp + f.duration > until);
    if (wanted.length < all.length) {
      if (wantsExtra) {
        wanted = all.slice(-(wanted.length + 1));
        wantsExtra = false;
      }
      ended = true;
    }
    if (wanted.length === 0 || cancelled()) return null;
    const low = wanted[0] as FrameTime;
    const high = wanted[wanted.length - 1] as FrameTime;
    last = low.timestamp - BEFORE;
    const frames: Held[] = [];
    held.add(frames);
    await decodeRange({
      ...options,
      from: low.timestamp + BEFORE,
      end: high.timestamp + Math.max(2 * BEFORE, high.duration / 2),
      deliver: async (frame, timestamp, duration, decodeMs) => {
        frames.push({ frame: await copyFrame(frame), timestamp, duration, decodeMs });
        return !cancelled();
      },
    });
    return frames;
  };

  let sent = 0;
  let coming: Promise<Held[] | null> | null = null;
  try {
    let current = await next();
    while (current && !cancelled()) {
      if (!ended) {
        coming = next();
        // Awaited below; a failure before then must not count as unhandled.
        coming.catch(() => {});
      } else coming = null;
      const stretch = current;
      while (stretch.length > 0) {
        const { frame, timestamp, duration, decodeMs } = stretch.pop() as Held;
        // deliver owns the frame from here, whatever it returns.
        if (!(await deliver(frame, timestamp, duration, decodeMs))) return sent;
        sent++;
      }
      held.delete(stretch);
      current = coming ? await coming : null;
    }
    return sent;
  } finally {
    // A stretch still decoding stops at its next frame (cancelled, or its frames are unwanted).
    const rest = held;
    held = new Set();
    const closeAll = () => {
      for (const frames of rest) for (const h of frames.splice(0)) h.frame.close();
    };
    closeAll();
    if (coming) void coming.then(closeAll, closeAll);
  }
}

/** The frames shown from `key` up to the next key frame, ascending. */
async function groupOf(packets: EncodedPacketSink, key: EncodedPacket): Promise<FrameTime[]> {
  const frames: FrameTime[] = [];
  let end = Infinity;
  let packet: EncodedPacket | null = key;
  while (packet) {
    if (packet !== key && packet.type === "key") {
      if (end !== Infinity) break;
      end = packet.timestamp;
    } else if (packet.timestamp < end)
      frames.push({
        timestamp: packet.timestamp,
        duration: packet.duration,
        key: packet === key,
      });
    // After the next key frame come, in decoding order, the pictures shown before it.
    else break;
    packet = await packets.getNextPacket(packet, { metadataOnly: true });
  }
  return frames.sort((a, b) => a.timestamp - b.timestamp);
}
