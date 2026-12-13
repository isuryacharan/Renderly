// The project's cover on the home screen (spec §4.3, decision record 0023): one frame of the
// sequence drawn by the export path (rule 5: the same frame graph and compositor as preview and
// export), small, kept as a JPEG in the project's cache and named in its meta file. It is drawn a
// few seconds after the last edit while nothing plays, and when the project is left; never as part
// of a save, so saving never waits for it.

import { flicksPerFrame, type ProjectStore, type ViewStore } from "@renderly/core";
import { mainSequenceId, playheadAt } from "../compound/navigation";
import { createExporter, type Cut } from "@renderly/engine";
import { readMeta, writeCover, type Dir } from "@renderly/storage";
import { COVER_EVENT } from "./cover-event";
import { encodeImage, frameSettings, type Exports } from "./exports";
import type { ExportSnapshot } from "./snapshot";

/** The cover's box: the sequence's shape fitted inside it. */
export const COVER_BOX = { width: 320, height: 180 };
/** How long after the last edit the cover is drawn again (ms). */
export const COVER_DELAY = 4000;
export { COVER_EVENT };

/** The sequence's size fitted inside the cover's box, in even pixels (encoders like them). */
export function coverSize(width: number, height: number): { width: number; height: number } {
  const scale = Math.min(COVER_BOX.width / width, COVER_BOX.height / height, 1);
  const even = (n: number) => Math.max(2, 2 * Math.round((n * scale) / 2));
  return { width: even(width), height: even(height) };
}

/** A cut's length on the timeline. */
const lengthOf = (cut: Cut) => cut.timing?.duration ?? cut.out - cut.in;

/**
 * The time the cover shows: the playhead's frame when a picture is there, else the first frame
 * of the first picture; null when the sequence shows no picture (adjustment layers alone are not
 * one). `frame` is the length of one frame of the sequence.
 */
export function coverTime(cuts: readonly Cut[], playhead: number, frame: number): number | null {
  const pictures = cuts.filter((cut) => !cut.adjustment && lengthOf(cut) > 0);
  if (pictures.length === 0) return null;
  const onGrid = Math.floor(playhead / frame) * frame;
  if (pictures.some((cut) => cut.start <= onGrid && onGrid < cut.start + lengthOf(cut)))
    return onGrid;
  const first = Math.min(...pictures.map((cut) => cut.start));
  return Math.ceil(first / frame) * frame;
}

/**
 * The cover of `snap` at `playhead` as a JPEG, drawn by the export path at cover size; null when
 * there is no picture to show; "skip" when some clips cannot be read now (offline media), so a
 * good cover is not replaced by one missing them.
 */
export async function drawCover(
  snap: ExportSnapshot,
  playhead: number,
): Promise<Blob | null | "skip"> {
  if (snap.missing > 0) return "skip";
  const time = coverTime(snap.cuts, playhead, flicksPerFrame(snap.fps));
  if (time === null) return null;
  const size = coverSize(snap.width, snap.height);
  const exporter = createExporter();
  try {
    const settings = frameSettings(snap, size.width, size.height);
    const pixels = await exporter.renderFrame(snap.files, snap.cuts, settings, time);
    return await encodeImage(pixels, size.width, size.height, "image/jpeg", 0.82);
  } finally {
    exporter.dispose();
  }
}

/**
 * Keeps one open project's cover current. Only the writer tab draws it. A failure leaves the
 * previous cover; it is a picture on the home screen and never worth an error.
 */
export class CoverKeeper {
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** The project revision the cover on disk shows, or -1 when it may show an older one. */
  private drawn = -1;
  private queue: Promise<void> = Promise.resolve();
  private readonly stop: Array<() => void> = [];
  private left = false;

  constructor(
    private readonly dir: Dir,
    private readonly folder: string,
    private readonly store: ProjectStore,
    private readonly view: ViewStore,
    private readonly exports: Exports,
    private readonly writer: () => boolean,
    private readonly delay = COVER_DELAY,
  ) {
    this.stop.push(store.subscribe(() => this.schedule()));
    // What the cover on disk shows: an edit made while the meta file is read is not in it.
    const opened = store.revision;
    // A project opened without a cover (made before covers, or never drawn) gets one soon.
    void readMeta(dir)
      .then((meta) => {
        if (meta && !meta.cover) this.schedule();
        else this.drawn = opened;
      })
      .catch(() => undefined);
  }

  /** Draws the cover now if the project changed since it was last drawn; then stops. */
  leave(): Promise<void> {
    if (this.left) return this.queue;
    this.left = true;
    this.clear();
    for (const stop of this.stop.splice(0)) stop();
    // Taken now: the editor's panels and font feed are going away.
    if (this.drawn === this.store.revision || !this.writer()) return this.queue;
    const { snap, playhead } = this.main();
    return this.enqueue(snap, playhead, this.store.revision);
  }

  /** Waits for the cover being drawn, if any (tests). */
  settled(): Promise<void> {
    return this.queue;
  }

  private schedule(): void {
    if (this.left) return;
    this.clear();
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.drawn === this.store.revision || !this.writer()) return;
      // Playback has the decoders and the GPU; try again once it stops.
      if (this.view.get().playing) return this.schedule();
      const { snap, playhead } = this.main();
      void this.enqueue(snap, playhead, this.store.revision);
    }, this.delay);
  }

  /** The main sequence at its playhead, also while a compound clip is open (S7.2). */
  private main(): { snap: ExportSnapshot | null; playhead: number } {
    const view = this.view.get();
    const id = mainSequenceId(this.store.project, view);
    return {
      snap: this.exports.snapshot({}, id ?? undefined),
      playhead: playheadAt(this.store.project, view, 0),
    };
  }

  private clear(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  private enqueue(snap: ExportSnapshot | null, playhead: number, revision: number): Promise<void> {
    this.queue = this.queue.then(async () => {
      try {
        const picture = snap ? await drawCover(snap, playhead) : null;
        if (picture === "skip") return;
        await writeCover(this.dir, picture);
        this.drawn = revision;
        dispatchEvent(new CustomEvent(COVER_EVENT, { detail: this.folder }));
      } catch {
        // The previous cover stays.
      }
    });
    return this.queue;
  }
}
