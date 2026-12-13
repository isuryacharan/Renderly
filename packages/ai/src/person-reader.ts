// One chunk of person masks from a file: its frames decoded in order, the model run once for each,
// and each mask smoothed with its neighbours' (person-smoothing.ts).
//
// The raw masks of the last frames are kept, so chunks read one after another, in either
// direction, run the model once for every source frame; only a chunk read alone also runs it for
// the one frame before and the one after it.

import {
  flicksToSeconds,
  INPUT_CHUNK,
  lookupSeconds,
  packFrames,
  sourceFlicks,
  type Flicks,
} from "@renderly/media";
import {
  ALL_FORMATS,
  BlobSource,
  Input,
  UrlSource,
  VideoSampleSink,
  type VideoSample,
} from "mediabunny";
import { modelInputSize, PERSON_BATCH, type PersonModel } from "./person-model";
import { smoothMask } from "./person-smoothing";

const RAW_KEPT = 160;

export interface MaskFrame {
  time: Flicks;
  mask: Uint8Array;
}

export class PersonReader {
  private readonly input: Input;
  private readonly raw = new Map<Flicks, Uint8Array>();
  private opened: Promise<{
    sink: VideoSampleSink;
    first: number;
    size: { width: number; height: number };
  }> | null = null;
  /** The decode going on: frames in order, the next one not yet taken. */
  private frames: AsyncGenerator<VideoSample, void, unknown> | null = null;
  private held: VideoSample | null = null;
  /** Frames the model has run on. */
  runs = 0;

  constructor(file: Blob | { url: string }) {
    this.input = new Input({
      source: file instanceof Blob ? new BlobSource(file) : new UrlSource(file.url),
      formats: ALL_FORMATS,
    });
  }

  private open() {
    return (this.opened ??= (async () => {
      const track = await this.input.getPrimaryVideoTrack();
      if (!track || !(await track.canDecode())) throw new Error("The video cannot be read");
      return {
        sink: new VideoSampleSink(track),
        first: await track.getFirstTimestamp(),
        size: modelInputSize(await track.getDisplayWidth(), await track.getDisplayHeight()),
      };
    })());
  }

  /** The next frame without taking it. */
  private async peek(): Promise<VideoSample | null> {
    if (!this.held && this.frames) {
      const next = await this.frames.next();
      this.held = next.done ? null : next.value;
      if (next.done) this.frames = null;
    }
    return this.held;
  }

  /** The chunk's masks, packed for the cache. */
  async chunk(model: PersonModel, chunk: number): Promise<{ packed: Uint8Array; frames: number }> {
    const { sink, first, size } = await this.open();
    const from = chunk * INPUT_CHUNK;
    const to = from + INPUT_CHUNK;
    // The frame before the chunk is the one showing just before it.
    const lead = Math.max(0, from - 1);
    const ahead = await this.peek();
    const at = ahead ? sourceFlicks(ahead.timestamp, first) : null;
    const last = [...this.raw.keys()]
      .filter((t) => t < from)
      .sort((a, b) => a - b)
      .at(-1);
    // Go on with the decode there is when it stands at this chunk's first frame and the mask
    // before it is known (or there is none before it).
    const carriesOn =
      at !== null &&
      at >= from &&
      at < from + INPUT_CHUNK / 2 &&
      (from === 0 || (last !== undefined && from - last < INPUT_CHUNK / 2)) &&
      this.contiguous;
    if (!carriesOn) {
      await this.stop();
      this.frames = sink.samples(from === 0 ? first : lookupSeconds(lead, first) - 2e-6);
    }
    const canvas = new OffscreenCanvas(size.width, size.height);
    const context = canvas.getContext("2d", { willReadFrequently: true, alpha: false });
    if (!context) throw new Error("No 2D canvas for the person model");
    // The model works on one batch while the next is decoded and read back.
    const frames: { time: Flicks; mask: Uint8Array | null }[] = [];
    let batch: { frame: (typeof frames)[number]; data: Uint8ClampedArray }[] = [];
    let working: Promise<void> = Promise.resolve();
    const flush = async () => {
      const now = batch;
      batch = [];
      await working;
      if (now.length === 0) return;
      working = model
        .run(
          now.map((b) => b.data),
          size.width,
          size.height,
        )
        .then((results) => {
          this.runs += now.length;
          now.forEach(({ frame }, i) => (frame.mask = results[i] as Uint8Array));
        });
      // A failure is met where the batch is waited for.
      working.catch(() => undefined);
    };
    for (;;) {
      const sample = await this.peek();
      if (!sample) break;
      const time = sourceFlicks(sample.timestamp, first);
      const frame = { time, mask: this.raw.get(time) ?? null };
      frames.push(frame);
      if (!frame.mask) {
        sample.draw(context, 0, 0, size.width, size.height);
        const { data } = context.getImageData(0, 0, size.width, size.height);
        batch.push({ frame, data });
        if (batch.length === PERSON_BATCH) await flush();
      }
      // The frame after the chunk stays next in line for the chunk after this one.
      if (time >= to) break;
      sample.close();
      this.held = null;
    }
    await flush();
    await working;
    const masks: MaskFrame[] = [];
    let after: Uint8Array | null = null;
    let before: MaskFrame | null =
      carriesOn && last !== undefined
        ? { time: last, mask: this.raw.get(last) as Uint8Array }
        : null;
    for (const frame of frames) {
      const { time } = frame;
      const mask = frame.mask as Uint8Array;
      this.raw.set(time, mask);
      if (time < from) before = { time, mask };
      else if (time < to) masks.push({ time, mask });
      else after = mask;
    }
    for (const old of this.raw.keys()) {
      if (this.raw.size <= RAW_KEPT) break;
      this.raw.delete(old);
    }
    this.contiguous = true;
    const n = size.width * size.height;
    const data = new Uint8Array(n * masks.length);
    masks.forEach(({ mask }, i) =>
      data.set(
        smoothMask((masks[i - 1] ?? before)?.mask ?? null, mask, masks[i + 1]?.mask ?? after),
        i * n,
      ),
    );
    const packed = await packFrames({ ...size, times: masks.map((m) => m.time), data });
    return { packed, frames: masks.length };
  }

  /** The decode stands right after a chunk that was read to its end. */
  private contiguous = false;

  private async stop(): Promise<void> {
    this.contiguous = false;
    this.held?.close();
    this.held = null;
    const frames = this.frames;
    this.frames = null;
    await frames?.return();
  }

  async dispose(): Promise<void> {
    await this.stop();
    this.input.dispose();
  }
}

/** How long a chunk lasts, in seconds (for progress). */
export const CHUNK_SECONDS = flicksToSeconds(INPUT_CHUNK);
