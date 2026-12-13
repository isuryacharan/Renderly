// The render and export workers' side of the AI inputs (S11.1, S11.2, decision 0059): asks the
// input service on the main thread for the chunks of masks the frames need, keeps the ones near
// the playhead, and finds the mask of a source frame by the frame's own start time.

import {
  chunkKey,
  chunkOf,
  FLICKS_PER_SECOND,
  frameIndexAt,
  unpackFrames,
  type Flicks,
  type FrameInput,
  type FromInputHost,
  type InputChunkId,
  type InputFrames,
  type ToInputHost,
} from "@renderly/media";

/** One source frame's input: a byte a texel, rows top first, upright, of the whole picture. */
export interface InputMask {
  /** Names the frame: the same id is the same picture. */
  id: string;
  width: number;
  height: number;
  data: Uint8Array;
}

/** An input of the source frame showing at `time` (file time) of a media item. */
export interface InputNeed {
  input: FrameInput;
  media: string;
  time: Flicks;
}

export type InputFound =
  /** The frame's own mask. */
  | { state: "exact"; mask: InputMask }
  /** Not here yet: the nearest one kept, if any is near enough to stand in. */
  | { state: "waiting"; mask: InputMask | null }
  /** It cannot be had now; the picture is drawn without it. */
  | { state: "unavailable"; reason: string };

/** Chunks kept: half a second of 1080p masks is at most 4.5 MB at 60 frames a second. */
const KEPT = 16;
/** A frame that stays up for longer than this many chunks is not looked for further back. */
const LOOK_BACK = 20;
/** How far off a mask may stand in for one that is late (playback ahead of the model). */
const STAND_IN: Flicks = FLICKS_PER_SECOND;

type Port = Pick<MessagePort, "postMessage" | "onmessage">;

export class InputClient {
  private readonly kept = new Map<string, { id: InputChunkId; frames: InputFrames }>();
  private readonly refused = new Map<string, string>();
  private wanted = "";
  private wantedKeys = new Set<string>();
  private waiters: (() => void)[] = [];

  /**
   * `onArrived`: something changed that a picture at rest should be drawn again for. `latched`:
   * what could not be had stays so (an export must not change half way).
   */
  constructor(
    private readonly port: Port,
    private readonly onArrived: () => void = () => {},
    private readonly latched = false,
  ) {
    port.onmessage = (event: MessageEvent<FromInputHost>) => void this.receive(event.data);
  }

  private async receive(message: FromInputHost): Promise<void> {
    if (message.type === "changed") {
      if (this.latched || this.refused.size === 0) return;
      this.refused.clear();
      this.wanted = "";
    } else if (message.type === "unavailable") {
      this.refused.set(chunkKey(message.id), message.reason);
    } else {
      const key = chunkKey(message.id);
      try {
        this.kept.set(key, { id: message.id, frames: await unpackFrames(message.packed) });
      } catch (error) {
        this.refused.set(key, error instanceof Error ? error.message : String(error));
      }
      for (const old of this.kept.keys()) {
        if (this.kept.size <= KEPT) break;
        if (old !== key && !this.wantedKeys.has(old)) this.kept.delete(old);
      }
    }
    for (const wake of this.waiters.splice(0)) wake();
    this.onArrived();
  }

  /** A new export on this worker: what an earlier one could not have is asked for again. */
  forget(): void {
    this.refused.clear();
    this.wanted = "";
  }

  /** Looks a frame up; `missing` is the chunk that has to come first. */
  private look(
    need: InputNeed,
  ): { mask: InputMask } | { missing: InputChunkId } | { reason: string } {
    const first = chunkOf(need.time);
    // A chunk holds the frames that start in it: a frame that started earlier is in one before.
    for (let chunk = first; chunk >= 0 && chunk > first - LOOK_BACK; chunk--) {
      const id = { input: need.input, media: need.media, chunk };
      const key = chunkKey(id);
      const reason = this.refused.get(key);
      if (reason !== undefined) return { reason };
      const entry = this.kept.get(key);
      if (!entry) return { missing: id };
      const index = frameIndexAt(entry.frames.times, need.time);
      if (index < 0) continue;
      this.kept.delete(key);
      this.kept.set(key, entry);
      return { mask: maskAt(key, entry.frames, index) };
    }
    return { reason: "The footage has no frame there" };
  }

  find(need: InputNeed): InputFound {
    const found = this.look(need);
    if ("mask" in found) return { state: "exact", mask: found.mask };
    if ("reason" in found) return { state: "unavailable", reason: found.reason };
    let best: InputMask | null = null;
    let distance = STAND_IN;
    for (const [key, { id, frames }] of this.kept) {
      if (id.input !== need.input || id.media !== need.media) continue;
      const index = Math.max(0, frameIndexAt(frames.times, need.time));
      const time = frames.times[index];
      if (time === undefined || Math.abs(time - need.time) >= distance) continue;
      distance = Math.abs(time - need.time);
      best = maskAt(key, frames, index);
    }
    return { state: "waiting", mask: best };
  }

  /** Asks for what `needs` (most urgent first) are still missing; forgets what it asked before. */
  want(needs: readonly InputNeed[]): void {
    const chunks = new Map<string, InputChunkId>();
    const all = new Set<string>();
    for (const need of needs) {
      all.add(chunkKey({ ...need, chunk: chunkOf(need.time) }));
      const found = this.look(need);
      if ("missing" in found) chunks.set(chunkKey(found.missing), found.missing);
    }
    this.wantedKeys = new Set([...all, ...chunks.keys()]);
    const list = [...chunks.keys()].join("\n");
    if (list === this.wanted) return;
    this.wanted = list;
    this.port.postMessage({ type: "want", chunks: [...chunks.values()] } satisfies ToInputHost);
  }

  /** Resolves when none of `needs` is waited for any more (or `stopped` says so). */
  async ready(
    needs: readonly InputNeed[],
    ahead: readonly InputNeed[] = [],
    stopped: () => boolean = () => false,
  ): Promise<void> {
    for (;;) {
      this.want([...needs, ...ahead]);
      if (stopped() || !needs.some((need) => "missing" in this.look(need))) return;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 250);
        this.waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }
}

function maskAt(key: string, frames: InputFrames, index: number): InputMask {
  const { width, height, data } = frames;
  const size = width * height;
  return {
    id: `${key}#${index}`,
    width,
    height,
    data: data.subarray(index * size, (index + 1) * size),
  };
}

/** Where the masks come from: the app's input service (packages/ai `InputService`). */
export interface InputHost {
  /** Serves a worker over `port`; returns what ends it. */
  connect(port: MessagePort): () => void;
}

let host: InputHost | null = null;

/**
 * Gives the previews and exporters made from now on their AI inputs; null: none, and clips that
 * would use them are drawn without.
 */
export function setInputHost(next: InputHost | null): void {
  host = next;
}

/** A port to the input host for a new worker, or null when there is none. */
export function connectInputs(): { port: MessagePort; end: () => void } | null {
  if (!host) return null;
  const channel = new MessageChannel();
  const end = host.connect(channel.port1);
  return { port: channel.port2, end };
}
