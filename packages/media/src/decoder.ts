// The decode service that runs inside a worker. One service holds one open file.
//
// Media is read by byte range (BlobSource / UrlSource) and never loaded whole. Each decoded
// frame is transferred, not copied, to the client. The client returns a credit for every frame
// it closes (see CreditGate).

import {
  ALL_FORMATS,
  BlobSource,
  EncodedPacketSink,
  Input,
  UnsupportedInputFormatError,
  UrlSource,
  VideoSampleSink,
} from "mediabunny";
import { CreditGate } from "./credits";
import { createExactSeeker, type ExactSeeker } from "./exact-seek";
import { decodeRange } from "./range-decode";
import { copyFrame, decodeReverse } from "./reverse-decode";
import { isAllIntra } from "./proxy";

/** Packets read when a file opens to tell whether it is all-intra. */
const INTRA_PACKETS = 60;
import type {
  DecodeStats,
  FromWorker,
  MediaInput,
  OpenResult,
  ReadOptions,
  SeekMode,
  ToWorker,
} from "./protocol";
import {
  flicksToSeconds,
  lookupSeconds,
  REVERSE_MARGIN,
  reversedInterval,
  reversedLookup,
  secondsToFlicks,
  sourceFlicks,
  type Flicks,
} from "./time";

/** Before a range's end, in seconds: inside the last frame it shows. */
const LAST_MARGIN = 1e-5;

/** The parts of a Worker scope or MessagePort that the decoder and its client use. */
export interface Endpoint {
  postMessage(message: unknown, transfer: Transferable[]): void;
  onmessage: ((event: MessageEvent) => void) | null;
}

interface OpenFile {
  input: Input;
  samples: VideoSampleSink;
  packets: EncodedPacketSink;
  seeker: ExactSeeker | null;
  config: VideoDecoderConfig;
  codec: string;
  /** Timestamp of the first video frame, in seconds. Source time 0 maps to it. */
  first: number;
  /** Every frame is a key frame, as far as its first packets say. */
  intra: boolean;
  credits: CreditGate;
}

export function serveDecoder(endpoint: Endpoint): void {
  let file: OpenFile | null = null;
  /** Tests only (see "test-seek-delay"). */
  let seekDelayMs = 0;
  /** Id of the play or seek that may send frames. Anything else stops at its next step. */
  let current = 0;
  let framesSent = 0;
  let framesHeld = 0;

  const post = (message: FromWorker, transfer: Transferable[] = []) =>
    endpoint.postMessage(message, transfer);

  function stopCurrent(): void {
    current = 0;
    file?.credits.cancelWaiters();
  }

  function closeFile(): void {
    stopCurrent();
    file?.input.dispose();
    file = null;
  }

  /** Whether the first packets are all key packets (metadata only: no media is read). */
  async function allIntra(packets: EncodedPacketSink): Promise<boolean> {
    const keys: boolean[] = [];
    let packet = await packets.getFirstPacket({ metadataOnly: true });
    while (packet && keys.length < INTRA_PACKETS) {
      keys.push(packet.type === "key");
      if (packet.type !== "key") break;
      packet = await packets.getNextPacket(packet, { metadataOnly: true });
    }
    return isAllIntra(keys);
  }

  async function open(input: MediaInput, maxFramesInFlight: number): Promise<OpenResult> {
    closeFile();
    const source = input instanceof Blob ? new BlobSource(input) : new UrlSource(input.url);
    const media = new Input({ source, formats: ALL_FORMATS });
    try {
      const tracks = await media.getTracks();
      const video = await media.getPrimaryVideoTrack();
      if (!video) {
        media.dispose();
        return { ok: false, reason: "no-video-track" };
      }
      const codec = await video.getCodec();
      const config = await video.getDecoderConfig();
      if (!codec || !config || !(await video.canDecode())) {
        media.dispose();
        return { ok: false, reason: "unsupported-codec", codec };
      }
      const first = await video.getFirstTimestamp();
      const end = await video.computeDuration();
      const packets = new EncodedPacketSink(video);
      const intra = await allIntra(packets);
      file = {
        input: media,
        samples: new VideoSampleSink(video),
        packets,
        seeker: createExactSeeker(packets, config, codec),
        config,
        codec,
        first,
        intra,
        credits: new CreditGate(maxFramesInFlight),
      };
      return {
        ok: true,
        intra,
        duration: secondsToFlicks(end - first),
        width: await video.getDisplayWidth(),
        height: await video.getDisplayHeight(),
        rotation: await video.getRotation(),
        codec,
        tracks: await Promise.all(
          tracks.map(async (t) => ({
            kind: t.isVideoTrack() ? ("video" as const) : ("audio" as const),
            codec: await t.getCodec(),
          })),
        ),
      };
    } catch (error) {
      media.dispose();
      if (error instanceof UnsupportedInputFormatError) {
        return { ok: false, reason: "unsupported-format", detail: error.message };
      }
      throw error;
    }
  }

  /**
   * Sends one frame if `id` is still current and a credit is available. Takes ownership of
   * `frame`: it is either transferred or closed.
   */
  async function send(
    f: OpenFile,
    id: number,
    frame: VideoFrame,
    timestamp: number,
    duration: number,
    decodeMs?: number,
    /** Read backwards: the reversed time `time` counts from, and the earliest the frame starts. */
    backwards?: { reverse: Flicks; from?: Flicks },
  ): Promise<boolean> {
    framesHeld++;
    let sent = false;
    try {
      if (current !== id) return false;
      const granted = await f.credits.acquire();
      if (current !== id) {
        if (granted) f.credits.release();
        return false;
      }
      post(
        {
          type: "frame",
          id,
          frame,
          ...(backwards
            ? reversedInterval(
                sourceFlicks(timestamp, f.first),
                secondsToFlicks(duration),
                backwards.reverse,
                backwards.from,
              )
            : { time: sourceFlicks(timestamp, f.first), duration: secondsToFlicks(duration) }),
          ...(decodeMs === undefined ? {} : { decodeMs }),
        },
        [frame],
      );
      framesSent++;
      sent = true;
      return true;
    } finally {
      if (!sent) frame.close();
      framesHeld--;
    }
  }

  /** The pace of each play in progress (ms between decode submissions). */
  const paces = new Map<number, number>();

  async function play(
    f: OpenFile,
    id: number,
    from: Flicks,
    to: Flicks,
    paceMs: number,
    read: ReadOptions = {},
  ) {
    paces.set(id, paceMs);
    const { reverse } = read;
    if (reverse !== undefined) {
      // The first frame holds from the start of the range (the file may end before it).
      let start: Flicks | undefined = from;
      return decodeReverse({
        packets: f.packets,
        config: f.config,
        codec: f.codec,
        from: reversedLookup(reverse, from, f.first),
        until: f.first + flicksToSeconds(reverse - to + REVERSE_MARGIN),
        ...(read.extra ? { extra: true } : {}),
        ...(read.holdBytes === undefined ? {} : { holdBytes: read.holdBytes }),
        intra: f.intra,
        pace: () => paces.get(id) ?? 0,
        cancelled: () => current !== id,
        deliver: (frame, timestamp, duration, decodeMs) => {
          const sent = send(f, id, frame, timestamp, duration, decodeMs, {
            reverse,
            ...(start === undefined ? {} : { from: start }),
          });
          start = undefined;
          return sent;
        },
      });
    }
    let end = f.first + flicksToSeconds(to);
    if (read.extra) {
      // Up to the end of the frame after the one showing just before `to`.
      const last = await f.packets.getPacket(end - LAST_MARGIN, { metadataOnly: true });
      const after =
        last &&
        (await f.packets.getPacket(last.timestamp + last.duration + LAST_MARGIN, {
          metadataOnly: true,
        }));
      if (after) end = Math.max(end, after.timestamp + after.duration / 2);
      if (current !== id) return 0;
    }
    return decodeRange({
      packets: f.packets,
      config: f.config,
      codec: f.codec,
      from: lookupSeconds(from, f.first),
      // The end is exclusive: a frame starting exactly at `to` belongs to whatever comes next.
      end,
      pace: () => paces.get(id) ?? 0,
      cancelled: () => current !== id,
      deliver: (frame, timestamp, duration, decodeMs) =>
        send(f, id, frame, timestamp, duration, decodeMs),
    });
  }

  async function seek(
    f: OpenFile,
    id: number,
    time: Flicks,
    mode: SeekMode,
    read: ReadOptions = {},
  ): Promise<number> {
    const { reverse } = read;
    const backwards = reverse === undefined ? undefined : { reverse, from: time };
    let target =
      reverse === undefined ? lookupSeconds(time, f.first) : reversedLookup(reverse, time, f.first);
    const cancelled = () => current !== id;
    if (seekDelayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, seekDelayMs));
      if (cancelled()) return 0;
    }

    if (mode === "exact" && f.seeker) {
      const result = await f.seeker.seek(target, cancelled);
      if (result === null) return 0;
      if (result !== "fallback") {
        // Copied as backwards playback copies its frames, so both upload to the same pixels.
        const frame = backwards ? await copyFrame(result.frame) : result.frame;
        const { timestamp, duration } = result;
        return (await send(f, id, frame, timestamp, duration, undefined, backwards)) ? 1 : 0;
      }
    }

    if (mode === "keyframe") {
      const key = await f.packets.getKeyPacket(target, { metadataOnly: true });
      if (key) target = key.timestamp;
    }
    if (cancelled()) return 0;
    const sample = await f.samples.getSample(target);
    if (!sample) return 0;
    const whole = sample.toVideoFrame();
    const frame = backwards && mode === "exact" ? await copyFrame(whole) : whole;
    const { timestamp, duration } = sample;
    sample.close();
    // A key frame stands in for the time asked, whatever its own place.
    return (await send(f, id, frame, timestamp, duration, undefined, backwards)) ? 1 : 0;
  }

  async function run(id: number, job: (f: OpenFile) => Promise<number>): Promise<void> {
    if (!file) throw new Error("No file is open");
    stopCurrent();
    current = id;
    try {
      post({ type: "done", id, frames: await job(file) });
    } finally {
      if (current === id) current = 0;
    }
  }

  function stats(): DecodeStats {
    return {
      framesInFlight: file?.credits.inFlight ?? 0,
      framesSent,
      framesHeld,
      seekFramesSkipped: file?.seeker?.counts.skipped ?? 0,
      seekFramesDecoded: file?.seeker?.counts.decoded ?? 0,
    };
  }

  async function handle(message: ToWorker): Promise<void> {
    switch (message.type) {
      case "open":
        post({
          type: "opened",
          id: message.id,
          result: await open(message.input, message.maxFramesInFlight),
        });
        return;
      case "play":
        return run(message.id, (f) =>
          play(f, message.id, message.from, message.to, message.paceMs ?? 0, message.read),
        ).finally(() => paces.delete(message.id));
      case "pace":
        if (paces.has(message.id)) paces.set(message.id, message.paceMs);
        return;
      case "seek":
        return run(message.id, (f) =>
          seek(f, message.id, message.time, message.mode, message.read),
        );
      case "stop":
        if (current === message.id) stopCurrent();
        return;
      case "credit":
        file?.credits.release(message.count);
        return;
      case "stats":
        post({ type: "stats", id: message.id, stats: stats() });
        return;
      case "test-seek-delay":
        seekDelayMs = Math.max(0, message.ms);
        return;
      case "close":
        closeFile();
        post({ type: "closed", id: message.id });
        return;
    }
  }

  endpoint.onmessage = (event: MessageEvent<ToWorker>) => {
    const message = event.data;
    handle(message).catch((error: unknown) => {
      const id = "id" in message ? message.id : 0;
      post({ type: "error", id, message: error instanceof Error ? error.message : String(error) });
    });
  };
}
