// AI inputs per source frame (S11.1, S11.2, decision 0059): what the engine's workers and the
// input service on the main thread say to each other, and how results are packed.
//
// A result belongs to a source frame, named by the media item and the frame's own start time, never
// to a place on the timeline. Frames are grouped into chunks of half a second of source time: the
// unit asked for, computed, cached and sent. A consumer (the renderer, an exporter) posts the
// whole list of chunks it wants, most urgent first; a new list replaces the old one, so what is no
// longer wanted is forgotten.

import { FLICKS_PER_SECOND, type Flicks } from "./time";

/** The inputs a pack may declare (`AI_INPUTS` in @renderly/packs). */
export type FrameInput = "personMask" | "depth" | "face" | "pose";

export const INPUT_CHUNK: Flicks = FLICKS_PER_SECOND / 2;

/** A proxy's frame times may be rounded differently by less than this. */
const TIME_MARGIN: Flicks = FLICKS_PER_SECOND / 2000;

export const chunkOf = (time: Flicks): number =>
  Math.max(0, Math.floor((time + TIME_MARGIN) / INPUT_CHUNK));

export interface InputChunkId {
  input: FrameInput;
  /** The media item's id. */
  media: string;
  chunk: number;
}

export const chunkKey = (id: InputChunkId) => `${id.input}|${id.media}|${id.chunk}`;

/** One byte a texel for each frame that starts in the chunk: the mask of a person is 0 to 255. */
export interface InputFrames {
  width: number;
  height: number;
  /** Each frame's start, ascending. */
  times: Flicks[];
  data: Uint8Array;
}

export type ToInputHost = { type: "want"; chunks: InputChunkId[] };

export type FromInputHost =
  | { type: "chunk"; id: InputChunkId; packed: Uint8Array }
  /** It cannot be had (no model here, a file that cannot be read): not asked again until "changed". */
  | { type: "unavailable"; id: InputChunkId; reason: string }
  /** Something arrived that may make unavailable inputs available. */
  | { type: "changed" };

async function through(bytes: Uint8Array, stream: CompressionStream | DecompressionStream) {
  const source = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream();
  return new Uint8Array(
    await new Response(
      source.pipeThrough(stream as ReadableWritablePair<Uint8Array, Uint8Array<ArrayBuffer>>),
    ).arrayBuffer(),
  );
}

/** A chunk as it is cached and sent: the header's length, its JSON, then the frames deflated. */
export async function packFrames(frames: InputFrames): Promise<Uint8Array> {
  const { width, height, times } = frames;
  const header = new TextEncoder().encode(JSON.stringify({ width, height, times }));
  const body = await through(frames.data, new CompressionStream("deflate-raw"));
  const out = new Uint8Array(4 + header.length + body.length);
  new DataView(out.buffer).setUint32(0, header.length, true);
  out.set(header, 4);
  out.set(body, 4 + header.length);
  return out;
}

export async function unpackFrames(packed: Uint8Array): Promise<InputFrames> {
  const view = new DataView(packed.buffer, packed.byteOffset, packed.byteLength);
  const end = 4 + view.getUint32(0, true);
  const { width, height, times } = JSON.parse(
    new TextDecoder().decode(packed.subarray(4, end)),
  ) as Omit<InputFrames, "data">;
  const data = await through(packed.subarray(end), new DecompressionStream("deflate-raw"));
  if (data.length !== width * height * times.length)
    throw new Error("An AI input chunk is damaged");
  return { width, height, times, data };
}

/** The index of the frame showing at `time` among ascending starts; -1 before the first. */
export function frameIndexAt(times: readonly Flicks[], time: Flicks): number {
  let low = 0;
  let high = times.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if ((times[mid] as number) <= time + TIME_MARGIN) low = mid + 1;
    else high = mid;
  }
  return low - 1;
}
