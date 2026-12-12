// Parallel export (S9.4, decision 0051), the coordination: hands chunks to helpers (export workers
// that render and encode), keeps what they send until a chunk is whole, and gives whole chunks to
// the writer strictly in order. Memory is bounded: no chunk is started more than `window` places
// ahead of the one being written. A helper that fails is retired and its chunk done again by
// another; with none left, a fallback in the exporter's own worker finishes the export. Pure: it
// knows messages only, so it is tested without workers, GPU or encoders.

import type { ExportStages } from "./exporter";
import { sameDecoderConfig, type Chunk } from "./export-plan";

/** An encoded video packet on its way to the file. Times are seconds of the export. */
export interface ChunkPacket {
  data: Uint8Array;
  key: boolean;
  timestamp: number;
  duration: number;
  /** With the packets the encoder gave one (the first of every chunk). */
  config?: VideoDecoderConfig;
}

export type ToHelper<Job = unknown> =
  /** Sent once, first: everything needed to draw any frame. */
  | { type: "open"; job: Job }
  | { type: "chunk"; index: number; from: number; to: number }
  | { type: "pause"; paused: boolean }
  /** Stop now and let go of the GPU and the decoders. */
  | { type: "stop" }
  /** Test hook: lose the GPU context, now or just before output frame `atFrame`. */
  | { type: "lose-context"; atFrame?: number };

export type FromHelper =
  /** Output frame `frame` was given to the encoder (`hash` of its pixels, when asked). */
  | { type: "frame"; frame: number; heapMB: number | null; gpuMB: number; hash?: number }
  | { type: "packet"; packet: ChunkPacket }
  | { type: "done"; index: number; stages: ExportStages; gpuPeakMB: number }
  /** Holding (paused) before its next frame. */
  | { type: "held" }
  | { type: "failed"; message: string; gpuLost: boolean };

export interface ChunkHelper {
  send(message: ToHelper): void;
}

interface HelperState {
  helper: ChunkHelper;
  chunk: number | null;
  held: boolean;
  alive: boolean;
  local: boolean;
  gpuMB: number;
  gpuPeakMB: number;
  heapMB: number;
}

interface ChunkState extends Chunk {
  by: HelperState | null;
  /** Frames given to the encoder so far. */
  frames: number;
  packets: ChunkPacket[];
  done: boolean;
}

/** An export that cannot go on. */
export class ChunkFailure extends Error {
  constructor(
    message: string,
    readonly gpuLost = false,
  ) {
    super(message);
  }
}

export interface CoordinatorOptions {
  chunks: readonly Chunk[];
  helpers: readonly ChunkHelper[];
  /** What "open" carries. */
  job: unknown;
  /** Starts a helper in this worker, once every other one is gone. */
  fallback: () => ChunkHelper;
  /** Chunks that may be in memory or at work at once. */
  window: number;
  /** GPU memory the helpers may use together, in MB; past it one is let go. */
  gpuCeilingMB: number;
}

export class ChunkCoordinator {
  private readonly chunks: ChunkState[];
  private readonly helpers: HelperState[] = [];
  /** Chunks written to the file. */
  private written = 0;
  private paused = false;
  private failure: ChunkFailure | null = null;
  private config: VideoDecoderConfig | undefined;
  private waiters: (() => void)[] = [];
  private mostFrames = 0;
  /** Output frames of sound written so far, kept by the caller (see `soundLimit`). */
  soundAt = 0;
  readonly stages: ExportStages = { decode: 0, draw: 0, frame: 0, encode: 0, audio: 0 };
  /** Per output frame, the hash of the pixels given to the encoder, when asked for. */
  readonly hashes: number[] = [];
  /** Why helpers were retired, in order. */
  readonly retired: string[] = [];
  gpuPeakMB = 0;
  heapPeakMB = 0;

  constructor(private readonly options: CoordinatorOptions) {
    this.chunks = options.chunks.map((chunk) => ({
      ...chunk,
      by: null,
      frames: 0,
      packets: [],
      done: false,
    }));
    for (const helper of options.helpers) this.add(helper, false);
    this.assign();
  }

  private add(helper: ChunkHelper, local: boolean): void {
    this.helpers.push({
      helper,
      chunk: null,
      held: false,
      alive: true,
      local,
      gpuMB: 0,
      gpuPeakMB: 0,
      heapMB: 0,
    });
    helper.send({ type: "open", job: this.options.job });
  }

  /** Output frames given to an encoder so far (never goes back when a chunk is done again). */
  get frames(): number {
    const now = this.chunks.reduce((n, chunk) => n + chunk.frames, 0);
    this.mostFrames = Math.max(this.mostFrames, now);
    return this.mostFrames;
  }

  /** Output frames where a chunk other than the first begins. */
  get joins(): number[] {
    return this.chunks.slice(1).map((chunk) => chunk.from);
  }

  get gpuMB(): number {
    return this.helpers.reduce((n, h) => n + (h.alive ? h.gpuMB : 0), 0);
  }

  get heapMB(): number {
    return this.helpers.reduce((n, h) => n + (h.alive ? h.heapMB : 0), 0);
  }

  /** The sound may be written up to this output frame: the end of the last chunk in the window. */
  get soundLimit(): number {
    const last = Math.min(this.chunks.length, this.written + this.options.window) - 1;
    return this.chunks[last]?.to ?? 0;
  }

  /** Every helper at work is holding (the export is paused and `frames` will not change). */
  get held(): boolean {
    return this.paused && this.helpers.every((h) => !h.alive || h.chunk === null || h.held);
  }

  pause(paused: boolean): void {
    if (paused === this.paused) return;
    this.paused = paused;
    for (const h of this.alive()) {
      h.held = false;
      h.helper.send({ type: "pause", paused });
    }
    this.assign();
    this.wake();
  }

  /** Test hook: the helper that draws `atFrame` (or, now, one at work) loses its context. */
  loseContext(atFrame?: number): void {
    const alive = this.alive();
    if (atFrame !== undefined)
      for (const h of alive) h.helper.send({ type: "lose-context", atFrame });
    else (alive.find((h) => h.chunk !== null) ?? alive[0])?.helper.send({ type: "lose-context" });
  }

  stop(): void {
    for (const h of this.alive()) {
      h.alive = false;
      h.helper.send({ type: "stop" });
    }
  }

  /** Ends the export with an error from elsewhere (the sound). */
  fail(error: unknown): void {
    this.failure ??= new ChunkFailure(error instanceof Error ? error.message : String(error));
    this.wake();
  }

  receive(from: ChunkHelper, message: FromHelper): void {
    const helper = this.helpers.find((h) => h.helper === from);
    if (!helper?.alive) return;
    const chunk = helper.chunk === null ? undefined : this.chunks[helper.chunk];
    switch (message.type) {
      case "frame":
        if (chunk) chunk.frames = message.frame + 1 - chunk.from;
        helper.gpuMB = message.gpuMB;
        helper.heapMB = message.heapMB ?? 0;
        this.gpuPeakMB = Math.max(this.gpuPeakMB, this.gpuMB);
        this.heapPeakMB = Math.max(this.heapPeakMB, this.heapMB);
        if (message.hash !== undefined) this.hashes[message.frame] = message.hash;
        break;
      case "packet":
        chunk?.packets.push(message.packet);
        break;
      case "held":
        helper.held = this.paused;
        break;
      case "done":
        if (!chunk) break;
        chunk.done = true;
        helper.chunk = null;
        for (const key of Object.keys(this.stages) as (keyof ExportStages)[])
          this.stages[key] += message.stages[key];
        if (this.gpuMB > this.options.gpuCeilingMB && this.alive().length > 1)
          this.retire(helper, "The exports' graphics memory is over its budget");
        this.assign();
        break;
      case "failed":
        if (message.gpuLost) this.failure ??= new ChunkFailure(message.message, true);
        else this.retire(helper, message.message);
        break;
    }
    this.wake();
  }

  /** A helper's worker died. */
  lost(from: ChunkHelper, reason: string): void {
    const helper = this.helpers.find((h) => h.helper === from);
    if (!helper?.alive) return;
    this.retire(helper, reason);
    this.wake();
  }

  private alive(): HelperState[] {
    return this.helpers.filter((h) => h.alive);
  }

  /** Lets a helper go; whatever it was doing is done again by another. */
  private retire(helper: HelperState, reason: string): void {
    helper.alive = false;
    helper.helper.send({ type: "stop" });
    this.retired.push(reason);
    if (helper.chunk !== null) this.redo(this.chunks[helper.chunk] as ChunkState);
    helper.chunk = null;
    if (helper.local) {
      this.failure ??= new ChunkFailure(reason);
      return;
    }
    if (this.alive().length === 0 && this.chunks.some((chunk) => !chunk.done)) {
      this.add(this.options.fallback(), true);
      if (this.paused)
        (this.helpers.at(-1) as HelperState).helper.send({ type: "pause", paused: true });
    }
    this.assign();
  }

  private redo(chunk: ChunkState): void {
    chunk.by = null;
    chunk.frames = 0;
    chunk.packets = [];
    chunk.done = false;
  }

  /** Gives idle helpers the earliest chunks nobody has, inside the window. */
  private assign(): void {
    if (this.paused) return;
    const end = Math.min(this.chunks.length, this.written + this.options.window);
    for (const helper of this.alive()) {
      if (helper.chunk !== null) continue;
      let index = this.written;
      while (index < end && this.chunks[index]?.by) index++;
      if (index >= end) return;
      const chunk = this.chunks[index] as ChunkState;
      chunk.by = helper;
      helper.chunk = index;
      helper.helper.send({ type: "chunk", index, from: chunk.from, to: chunk.to });
    }
  }

  private wake(): void {
    for (const waiter of this.waiters.splice(0)) waiter();
  }

  /** Something happened (a message, a pause, sound written), or 50 ms went by. */
  changed(): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, 50);
      this.waiters.push(() => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  /** The sound reached output frame `frame`. */
  soundReached(frame: number): void {
    this.soundAt = frame;
    this.wake();
  }

  /**
   * Writes every chunk in order, each once it is whole and the sound has reached its end (so
   * neither track waits in memory for the other). Resolves when all are written or `stopped`.
   */
  async write(
    packet: (packet: ChunkPacket) => Promise<void>,
    stopped: () => boolean,
  ): Promise<void> {
    while (this.written < this.chunks.length && !stopped()) {
      if (this.failure) throw this.failure;
      const chunk = this.chunks[this.written] as ChunkState;
      if (!chunk.done || this.soundAt < chunk.to || this.paused) {
        await this.changed();
        continue;
      }
      const config = chunk.packets[0]?.config;
      if (this.written === 0) this.config = config;
      else if (!sameDecoderConfig(this.config, config)) {
        // This helper's encoder is not the one that began the track (the browser may have moved
        // it from hardware to software): what it made cannot be decoded as part of it.
        const by = chunk.by as HelperState;
        const reason = "The video encoder changed its settings part way";
        this.redo(chunk);
        if (by.alive) this.retire(by, reason);
        else this.assign();
        continue;
      }
      for (const one of chunk.packets) {
        if (stopped()) return;
        await packet(one);
      }
      chunk.packets = [];
      this.written++;
      this.assign();
      this.wake();
    }
    if (this.failure) throw this.failure;
  }
}
