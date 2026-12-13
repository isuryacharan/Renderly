// The coordinator with made-up helpers: no workers, GPU or encoders.

import { describe, expect, it } from "vitest";
import {
  ChunkCoordinator,
  type ChunkHelper,
  type ChunkPacket,
  type FromHelper,
  type ToHelper,
} from "./export-chunks";
import type { Chunk } from "./export-plan";

const CHUNKS: Chunk[] = Array.from({ length: 6 }, (_, i) => ({ from: i * 10, to: i * 10 + 10 }));
const STAGES = { decode: 1, draw: 1, frame: 1, encode: 1, audio: 0 };

class FakeHelper implements ChunkHelper {
  readonly got: ToHelper[] = [];
  parts!: ChunkCoordinator;
  constructor(readonly codec = "vp09") {}
  send(message: ToHelper): void {
    this.got.push(message);
  }
  get chunk() {
    const last = this.got.filter((m) => m.type === "chunk").at(-1);
    if (last?.type !== "chunk") throw new Error("no chunk");
    return last;
  }
  get chunks(): number[] {
    return this.got.flatMap((m) => (m.type === "chunk" ? [m.index] : []));
  }
  say(message: FromHelper): void {
    this.parts.receive(this, message);
  }
  /** Frames [from, from + count) of the current chunk. */
  frames(count: number, gpuMB = 10): void {
    const { from } = this.chunk;
    for (let k = from; k < from + count; k++) {
      this.say({
        type: "packet",
        packet: {
          data: new Uint8Array([k]),
          key: k === from,
          timestamp: k,
          duration: 1,
          ...(k === from ? { config: { codec: this.codec } } : {}),
        },
      });
      this.say({ type: "frame", frame: k, heapMB: 1, gpuMB });
    }
  }
  finish(gpuMB?: number): void {
    const { index } = this.chunk;
    this.frames(10, gpuMB);
    this.say({ type: "done", index, stages: STAGES, gpuPeakMB: 10 });
  }
}

function setup(count = 2, options: { window?: number; ceiling?: number; codecs?: string[] } = {}) {
  const helpers = Array.from({ length: count }, (_, i) => new FakeHelper(options.codecs?.[i]));
  const fallbacks: FakeHelper[] = [];
  const parts = new ChunkCoordinator({
    chunks: CHUNKS,
    helpers,
    job: "job",
    fallback: () => {
      const helper = new FakeHelper();
      helper.parts = parts;
      fallbacks.push(helper);
      return helper;
    },
    window: options.window ?? 4,
    gpuCeilingMB: options.ceiling ?? 1000,
  });
  for (const helper of helpers) helper.parts = parts;
  const written: number[] = [];
  let cancelled = false;
  const done = parts.write(
    (packet: ChunkPacket) => {
      written.push(packet.timestamp);
      return Promise.resolve();
    },
    () => cancelled,
  );
  done.catch(() => {});
  const [a, b] = helpers as [FakeHelper, FakeHelper];
  return { a, b, helpers, fallbacks, parts, written, done, cancel: () => (cancelled = true) };
}
/** Finishes every chunk the helper is given, until it gets no more. */
async function work(helper: FakeHelper) {
  for (let done = -1; helper.chunk.index !== done;) {
    done = helper.chunk.index;
    helper.finish();
    await tick();
  }
}
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));
const ALL = Array.from({ length: 60 }, (_, k) => k);

describe("ChunkCoordinator", () => {
  it("writes whole chunks in order, however they arrive", async () => {
    const { a, b, parts, written, done } = setup();
    parts.soundReached(60);
    b.finish(); // 1
    await tick();
    expect(written).toEqual([]);
    b.finish(); // 2
    a.finish(); // 0
    await tick();
    expect(written).toEqual(ALL.slice(0, 30));
    for (const helper of [b, a, b]) helper.finish();
    await done;
    expect(written).toEqual(ALL);
    expect(parts.frames).toBe(60);
    expect(parts.stages.encode).toBe(6);
  });

  it("starts no chunk further ahead than the window, and limits the sound to it", async () => {
    const { a, b, parts } = setup(2, { window: 3 });
    expect(parts.soundLimit).toBe(30);
    parts.soundReached(30);
    b.finish();
    b.finish();
    // Chunk 0 is still at work: 3 must wait although b is free.
    expect(b.chunks).toEqual([1, 2]);
    a.finish();
    await tick();
    expect([...a.chunks, ...b.chunks].sort()).toEqual([0, 1, 2, 3, 4]);
    expect(parts.soundLimit).toBe(60);
  });

  it("holds a chunk until the sound has reached its end", async () => {
    const { a, parts, written } = setup();
    a.finish();
    parts.soundReached(9);
    await tick();
    expect(written).toEqual([]);
    parts.soundReached(10);
    await tick();
    expect(written).toEqual(ALL.slice(0, 10));
  });

  it("does a lost helper's chunk again, writing nothing twice", async () => {
    const { a, b, parts, written, done } = setup();
    parts.soundReached(60);
    a.frames(5);
    const before = parts.frames;
    parts.lost(a, "The export helper worker stopped answering");
    expect(parts.frames).toBe(before); // progress never goes back
    // What a dead helper had still on its way is ignored.
    a.say({ type: "frame", frame: 5, heapMB: 1, gpuMB: 1 });
    await work(b);
    await done;
    expect(b.chunks).toEqual([1, 0, 2, 3, 4, 5]);
    expect(written).toEqual(ALL);
    expect(parts.retired).toEqual(["The export helper worker stopped answering"]);
  });

  it("finishes in this worker when every helper fails, and fails only when that does", async () => {
    const one = setup();
    one.parts.soundReached(60);
    one.a.finish();
    one.a.say({ type: "failed", message: "Encoder creation error.", gpuLost: false });
    one.b.say({ type: "failed", message: "Encoder creation error.", gpuLost: false });
    const local = one.fallbacks[0] as FakeHelper;
    expect(local.got[0]).toEqual({ type: "open", job: "job" });
    await work(local);
    await one.done;
    expect(one.written).toEqual(ALL);

    const two = setup();
    for (const helper of two.helpers)
      helper.say({ type: "failed", message: "no font", gpuLost: false });
    two.fallbacks[0]?.say({ type: "failed", message: "no font", gpuLost: false });
    await expect(two.done).rejects.toMatchObject({ message: "no font", gpuLost: false });
  });

  it("fails at once when a GPU context was lost", async () => {
    const { b, done } = setup();
    b.say({ type: "failed", message: "reset", gpuLost: true });
    await expect(done).rejects.toMatchObject({ message: "reset", gpuLost: true });
  });

  it("lets go of a helper whose encoder does not continue the track", async () => {
    const { a, b, parts, written, done } = setup(2, { codecs: ["hardware", "software"] });
    parts.soundReached(60);
    b.finish();
    a.finish();
    await tick();
    expect(written).toEqual(ALL.slice(0, 10));
    expect(b.got.at(-1)).toEqual({ type: "stop" });
    await work(a);
    await done;
    expect(written).toEqual(ALL);
  });

  it("is held once every helper at work says so, and gives out no work while paused", async () => {
    const { a, b, parts, written } = setup();
    parts.soundReached(60);
    parts.pause(true);
    expect(parts.held).toBe(false);
    a.say({ type: "held" });
    expect(parts.held).toBe(false);
    // b was finishing its chunk when the pause came.
    b.finish();
    expect(parts.held).toBe(true);
    expect(b.chunks).toEqual([1]);
    parts.pause(false);
    expect(parts.held).toBe(false);
    expect(b.chunks).toEqual([1, 2]);
    a.finish();
    await tick();
    expect(written).toEqual(ALL.slice(0, 20));
  });

  it("stops writing when cancelled", async () => {
    const { a, done, cancel, written } = setup();
    a.frames(3);
    cancel();
    await done;
    expect(written).toEqual([]);
  });

  it("lets helpers go while they use too much graphics memory together, never the last", () => {
    const { a, b, parts } = setup(2, { ceiling: 100 });
    a.frames(1, 80);
    b.finish(80);
    expect(parts.retired.length).toBe(1);
    a.finish(200);
    expect(parts.retired.length).toBe(1);
  });
});
