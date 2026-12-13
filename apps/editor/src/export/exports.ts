// Export jobs for one project session. Each export takes a snapshot of the project when it starts
// (snapshot.ts) and runs in its own export worker with its own decoders, so editing and playback
// go on meanwhile and cannot change what is written. Every export is a job (core `jobs.ts`): the
// jobs panel shows its progress and pauses or cancels it.

import {
  flicksPerFrame,
  Jobs,
  type JobResult,
  type LoudnessSubject,
  type Project,
  type ProjectStore,
  type ViewStore,
} from "@renderly/core";
import {
  createExporter,
  type ExportResult,
  OUTPUT_SAMPLE_RATE,
  planMix,
  type Exporter,
  type ExportSettings,
  type LoudnessResult,
} from "@renderly/engine";
import { t } from "../i18n";
import { diagnostics } from "../diagnostics";
import type { ProjectLuts } from "../colour/luts";
import { effectLibrary } from "../effects/library";
import { transitionLibrary } from "../effects/transitions";
import { itemLibrary } from "../items/library";
import { textFontFeed } from "../fonts/text-fonts";
import type { MediaStatus } from "../editor/media-status";
import { blamedEncoders, rememberEncoders } from "./memory";
import { deliver, isDownload } from "./save";
import { burnsCaptions, type ExportChoice, type ExportRange } from "./options";
import {
  drawsWords,
  exportSettings,
  snapshotForExport,
  type ExportSnapshot,
  type SnapshotOptions,
} from "./snapshot";

export interface ExportOutcome {
  file: string;
  /** Frames written (0 for sound only). */
  frames: number;
  seconds: number;
  /** The file was handed to the browser as a download (no save picker). */
  downloaded?: boolean;
}

declare global {
  interface Window {
    /** Dev builds only: the session's exports, for the end-to-end checks. */
    renderlyExports?: Exports;
  }
}

export class Exports {
  readonly jobs = new Jobs();
  /** The settings each job was started with (tests read them). */
  readonly started = new Map<number, ExportSettings>();
  /** How to run each export again: the same snapshot into the same file (decisions 0021, 0022). */
  private readonly again = new Map<
    number,
    () => { id: number; done: Promise<JobResult<ExportOutcome>> }
  >();
  /** The running exports' exporter jobs (the GPU checks lose their context). */
  private readonly runningJobs = new Map<number, { loseContext(atFrame?: number): void }>();
  /** Tests: workers to export on instead of the app's choice, and hashing of every frame (S9.4). */
  testOptions: { workers?: number; hashFrames?: boolean } = {};
  /** What each export returned (tests read it). */
  readonly results = new Map<number, ExportResult>();
  /** The exporters running now, by job (tests end their workers). */
  private readonly running = new Map<number, Exporter>();

  constructor(
    private readonly store: ProjectStore,
    private readonly view: ViewStore,
    private readonly status: MediaStatus,
    private readonly luts: ProjectLuts,
  ) {}

  private sequenceId(wanted?: string): string | null {
    const project = this.store.project;
    const id = wanted ?? this.view.get().sequence;
    return (project.sequences.find((s) => s.id === id) ?? project.sequences[0])?.id ?? null;
  }

  /** A media item's file when it can be read now (what an export reads), else null. */
  private fileOf(media: string): File | null {
    const state = this.status.get(media);
    return state?.status === "online" && !state.unsupported ? state.file : null;
  }

  /** Whether a media item can be read now. */
  readable = (media: string): boolean => this.fileOf(media) !== null;

  /** Measures the loudness (S8.1) of each subject in turn, as one job. */
  measureLoudness(
    label: string,
    subjects: readonly LoudnessSubject[],
  ): { id: number; done: Promise<JobResult<LoudnessResult[]>> } {
    return this.measure("loudness", label, subjects, (exporter, options) => {
      const { done, cancel } = exporter.measureLoudness(options);
      return { done: done.then((result) => result ?? "cancelled"), cancel };
    });
  }

  /**
   * Learns the noise (S8.3) of each subject in turn, as one job: a profile each, or null where
   * there was too little sound to tell.
   */
  measureNoise(
    label: string,
    subjects: readonly LoudnessSubject[],
  ): { id: number; done: Promise<JobResult<(number[] | null)[]>> } {
    return this.measure("noise", label, subjects, (exporter, options) =>
      exporter.measureNoise(options),
    );
  }

  /**
   * Measures each subject in turn, mixed by the export path in its own worker, as one job:
   * progress in seconds of sound, cancel between and within subjects.
   */
  private measure<R>(
    kind: string,
    label: string,
    subjects: readonly LoudnessSubject[],
    run: (
      exporter: Exporter,
      options: Parameters<Exporter["measureNoise"]>[0],
    ) => { done: Promise<R | "cancelled">; cancel(): void },
  ): { id: number; done: Promise<JobResult<R[]>> } {
    // Plans made now: later edits cannot reach a running measurement.
    const runs = subjects.map((subject) => {
      const files: File[] = [];
      const index = new Map<File, number>();
      const source = (media: string) => {
        const file = this.fileOf(media);
        if (!file) return null;
        let i = index.get(file);
        if (i === undefined) {
          i = files.length;
          files.push(file);
          index.set(file, i);
        }
        return i;
      };
      return { files, mix: planMix(subject.graph, source, OUTPUT_SAMPLE_RATE), subject };
    });
    const seconds = (s: LoudnessSubject) => Math.ceil((s.to - s.from) / 705_600_000);
    const total = runs.reduce((n, r) => n + seconds(r.subject), 0);
    return this.jobs.start<R[]>(kind, label, (report) => {
      let cancelled = false;
      let current: { cancel(): void } | null = null;
      const exporter = createExporter();
      report({ done: 0, total });
      const done = (async (): Promise<JobResult<R[]>> => {
        const results: R[] = [];
        let before = 0;
        try {
          for (const one of runs) {
            if (cancelled) return { ok: false, reason: "cancelled" };
            const measuring = run(exporter, {
              sources: one.files,
              mix: one.mix,
              from: one.subject.from,
              to: one.subject.to,
              onProgress: (at) => report({ done: before + at, total }),
            });
            current = measuring;
            const result = await measuring.done;
            if (result === "cancelled") return { ok: false, reason: "cancelled" };
            results.push(result);
            before += seconds(one.subject);
          }
          return { ok: true, value: results };
        } catch (error) {
          return {
            ok: false,
            reason: "failed",
            message: error instanceof Error ? error.message : String(error),
          };
        } finally {
          exporter.dispose();
        }
      })();
      return {
        done,
        cancel: () => {
          cancelled = true;
          current?.cancel();
        },
      };
    });
  }

  /**
   * The project as it is now (or `project`, a version of it), evaluated for export (captions in
   * the picture unless told not).
   */
  snapshot(
    options: SnapshotOptions = {},
    sequence?: string,
    project: Project = this.store.project,
  ): ExportSnapshot | null {
    const id = this.sequenceId(sequence);
    if (!id) return null;
    const fileOf = (media: string) => {
      const state = this.status.get(media);
      return state?.status === "online" && !state.unsupported ? state.file : null;
    };
    return snapshotForExport(
      project,
      id,
      fileOf,
      this.luts.all(),
      {
        ...effectLibrary.used(project),
        ...transitionLibrary.used(project),
      },
      Object.fromEntries(itemLibrary.stickers().map((s) => [s.key, s.data])),
      textFontFeed?.current() ?? [],
      itemLibrary.textItems(),
      options,
      this.luts.pictures.all(),
    );
  }

  /**
   * `snap` with its texts' fonts resolved for `project` (the project it was taken from): at once
   * when the font feed already holds them, else once they have loaded, so an export started while
   * a text's fonts load never writes frames without its words.
   */
  private withFonts(snap: ExportSnapshot, project: Project): Promise<ExportSnapshot> {
    if (snap.fonts.length === 0 && !snap.cuts.some(drawsWords)) return Promise.resolve(snap);
    if (!textFontFeed) return Promise.resolve(snap);
    return textFontFeed.fontsFor(project).then((fonts) => ({ ...snap, fonts }));
  }

  /** `snapshot` once the fonts its words need have loaded (prerendering draws from it). */
  async snapshotWithFonts(sequence?: string): Promise<ExportSnapshot | null> {
    const { project } = this.store;
    const snap = this.snapshot({}, sequence);
    return snap && this.withFonts(snap, project);
  }

  /** Starts a video, sound or GIF export of `range` (null: all of it) into `file`. */
  start(
    choice: ExportChoice,
    range: ExportRange | null,
    file: FileSystemFileHandle,
    /** Running an export again: the project and snapshot it was first taken from. */
    taken?: { project: Project; snap: ExportSnapshot | null },
    /** The sequence to export; the one on screen without it. */
    sequence?: string,
  ): { id: number; done: Promise<JobResult<ExportOutcome>> } {
    // Evaluated here, once: later edits make new projects and never reach this snapshot.
    const project = taken?.project ?? this.store.project;
    const snap = taken ? taken.snap : this.snapshot({ captions: burnsCaptions(choice) }, sequence);
    const ready = snap ? this.withFonts(snap, project) : null;
    const kind =
      choice.kind === "gif" ? "export-gif" : choice.kind === "audio" ? "export-audio" : "export";
    const encoders =
      choice.kind === "video"
        ? [`video:${choice.videoCodec}`, `audio:${choice.audioCodec}`]
        : choice.kind === "audio" && choice.audioFormat !== "wav"
          ? [`audio:${choice.audioFormat === "ogg" ? "opus" : "aac"}`]
          : [];
    const job = this.jobs.start<ExportOutcome>(kind, file.name, (report) => {
      if (!ready) throw new Error("There is no sequence to export");
      // The exporter starts once the texts' fonts are there; a cancel or pause before that
      // is kept and applied to it.
      let cancelled = false;
      let paused = false;
      let running: ReturnType<ReturnType<typeof createExporter>["start"]> | null = null;
      const done = (async (): Promise<JobResult<ExportOutcome>> => {
        const withFonts = await ready;
        if (cancelled) return { ok: false, reason: "cancelled" };
        const settings = exportSettings(choice, withFonts, range);
        this.started.set(job.id, settings);
        const exporter = createExporter();
        this.running.set(job.id, exporter);
        running = exporter.start({
          file,
          sources: withFonts.files,
          cuts: withFonts.cuts,
          mix: withFonts.mix,
          settings: this.testOptions.hashFrames ? { ...settings, hashFrames: true } : settings,
          ...(this.testOptions.workers ? { workers: this.testOptions.workers } : {}),
          onProgress: (p) =>
            report({ done: p.frames, total: p.total, ...(p.held ? { held: true } : {}) }),
        });
        if (paused) running.pause();
        this.runningJobs.set(job.id, running);
        return running.done
          .then((result): JobResult<ExportOutcome> => {
            this.results.set(job.id, result);
            if (result.ok) {
              rememberEncoders(encoders, "worked");
              return {
                ok: true,
                value: { file: file.name, frames: result.frames, seconds: result.seconds },
              };
            }
            // The GPU was reset part way: nothing is wrong with the settings; try again.
            if (result.reason === "failed" && result.gpuLost)
              return { ok: false, reason: "failed", message: t("export.error.gpuLost") };
            // The export's worker died (decision 0022): no encoder is to blame, and the job says
            // so in plain words. The file keeps what it had (the browser drops a write that was
            // never closed), and "Try again" writes into the same file.
            if (result.reason === "failed" && result.crashed) {
              return {
                ok: false,
                reason: "failed",
                message: t("app.recover.export", { reason: result.message }),
              };
            }
            // Only an encoder the failure names is remembered as failing (not a full disk).
            if (result.reason === "failed")
              rememberEncoders(blamedEncoders(encoders, result.message), "failed");
            return result;
          })
          .finally(() => {
            this.runningJobs.delete(job.id);
            this.running.delete(job.id);
            exporter.dispose();
          });
      })().then((result) => handOver(file, result));
      return {
        done,
        cancel: () => {
          cancelled = true;
          running?.cancel();
        },
        pause: () => {
          paused = true;
          running?.pause();
        },
        resume: () => {
          paused = false;
          running?.resume();
        },
      };
    });
    if (snap) this.started.set(job.id, exportSettings(choice, snap, range));
    this.again.set(job.id, () => this.start(choice, range, file, { project, snap }));
    void job.done.then((result) => {
      if (result.ok || result.reason === "failed")
        diagnostics.record({
          kind: "export",
          job: kind,
          result: result.ok ? "done" : "failed",
          codecs: encoders,
          message: result.ok ? "" : result.message,
        });
    });
    return job;
  }

  /** Whether job `id` failed and can be run again (decision record 0021: after a GPU reset). */
  canRetry(id: number): boolean {
    return this.jobs.get(id)?.state === "failed" && this.again.has(id);
  }

  /** Runs failed export `id` again: the same snapshot into the same file. */
  retry(id: number): { id: number; done: Promise<JobResult<ExportOutcome>> } | null {
    const run = this.again.get(id);
    if (!run || !this.canRetry(id)) return null;
    this.again.delete(id);
    return run();
  }

  /**
   * Test hook: loses running export `id`'s GPU context, now or just before frame `atFrame`.
   * Development builds only.
   */
  loseContext(id: number, atFrame?: number): boolean {
    if (!import.meta.env.DEV) return false;
    const job = this.runningJobs.get(id);
    job?.loseContext(atFrame);
    return job !== undefined;
  }

  /** Tests only: ends the worker (or a decoder or helper) of the export running as job `id`. */
  testKill(id: number, which: "export" | "decode" | "helper" = "export"): boolean {
    const exporter = this.running.get(id);
    exporter?.testKill(which);
    return exporter !== undefined;
  }

  /**
   * Test hook: the frame at `time` composited by the export path, as 8-bit RGBA (rows bottom
   * first), to compare with the preview's. Development builds only.
   */
  async exportPixels(time: number, options: SnapshotOptions = {}): Promise<Uint8Array> {
    if (!import.meta.env.DEV) throw new Error("exportPixels is a development hook");
    const taken = this.snapshot(options);
    if (!taken) throw new Error("There is no sequence to export");
    const snap = await this.withFonts(taken, this.store.project);
    const exporter = createExporter();
    try {
      return await exporter.renderFrame(snap.files, snap.cuts, frameSettings(snap), time);
    } finally {
      exporter.dispose();
    }
  }

  /**
   * Moments of `sequence` in `project` (a version of the open one), drawn by the export path at
   * `width` pixels and laid out in rows on one picture (automation, decision 0062).
   */
  async contactSheet(
    project: Project,
    sequence: string,
    times: readonly number[],
    width: number,
  ): Promise<{ picture: Blob; width: number; height: number; columns: number; rows: number }> {
    const taken = this.snapshot({}, sequence, project);
    if (!taken) throw new Error("There is no sequence to draw");
    const snap = await this.withFonts(taken, project);
    // Even sides, as every picture the export path draws has.
    const w = Math.max(2, Math.round(Math.min(width, snap.width) / 2) * 2);
    const h = Math.max(2, Math.round((w * snap.height) / snap.width / 2) * 2);
    const columns = Math.min(times.length, Math.ceil(Math.sqrt(times.length)));
    const rows = Math.ceil(times.length / columns);
    const sheet = new Uint8Array(columns * w * rows * h * 4);
    const frame = flicksPerFrame(snap.fps);
    const exporter = createExporter();
    try {
      for (const [i, time] of times.entries()) {
        const pixels = await exporter.renderFrame(
          snap.files,
          snap.cuts,
          frameSettings(snap, w, h),
          Math.floor(time / frame) * frame,
        );
        // Rows come bottom first, and encodeImage turns the whole sheet over: so does this.
        const left = (i % columns) * w;
        const below = (rows - 1 - Math.floor(i / columns)) * h;
        for (let y = 0; y < h; y++)
          sheet.set(
            pixels.subarray(y * w * 4, (y + 1) * w * 4),
            ((below + y) * columns * w + left) * 4,
          );
      }
    } finally {
      exporter.dispose();
    }
    const size = { width: columns * w, height: rows * h };
    const picture = await encodeImage(sheet, size.width, size.height, "image/jpeg", 0.85);
    return { picture, ...size, columns, rows };
  }

  /**
   * Writes the frame at the playhead, composited by the export path, as a PNG into `file`: of the
   * sequence on screen, or of another at its own playhead (`of`).
   */
  startFrame(
    file: FileSystemFileHandle,
    of?: { sequence: string; playhead: number },
  ): { id: number; done: Promise<JobResult<ExportOutcome>> } {
    const project = this.store.project;
    const taken = this.snapshot({}, of?.sequence);
    const ready = taken ? this.withFonts(taken, project) : null;
    const id = this.sequenceId(of?.sequence);
    const sequence = this.store.project.sequences.find((s) => s.id === id);
    const playhead = of?.playhead ?? this.view.get().playhead;
    return this.jobs.start<ExportOutcome>("export-frame", file.name, (report) => {
      if (!taken || !ready || !sequence) throw new Error("There is no sequence to export");
      // The frame on screen: the playhead on the sequence's grid, inside the sequence.
      const frame = flicksPerFrame(sequence.fps);
      const last = Math.max(0, Math.ceil(taken.duration / frame) - 1) * frame;
      const time = Math.min(last, Math.floor(playhead / frame) * frame);
      let cancelled = false;
      const exporter = createExporter();
      report({ done: 0, total: 1 });
      const done = (async (): Promise<JobResult<ExportOutcome>> => {
        try {
          const snap = await ready;
          if (cancelled) throw new Cancelled();
          const settings = frameSettings(snap);
          const pixels = await exporter.renderFrame(snap.files, snap.cuts, settings, time);
          if (cancelled) throw new Cancelled();
          const png = await encodeImage(pixels, settings.width, settings.height);
          if (cancelled) throw new Cancelled();
          const writable = await file.createWritable();
          await writable.write(png);
          await writable.close();
          report({ done: 1, total: 1 });
          return { ok: true, value: { file: file.name, frames: 1, seconds: 0 } };
        } catch (error) {
          await removeFile(file);
          if (error instanceof Cancelled) return { ok: false, reason: "cancelled" };
          return {
            ok: false,
            reason: "failed",
            message: error instanceof Error ? error.message : String(error),
          };
        } finally {
          exporter.dispose();
        }
      })().then((result) => handOver(file, result));
      return { done, cancel: () => (cancelled = true) };
    });
  }

  dispose(): void {
    this.jobs.cancelAll();
  }
}

class Cancelled extends Error {}

/**
 * A finished export into a download target (a browser without a save picker, save.ts) is handed
 * to the browser as a download; one that fails to download says so.
 */
async function handOver(
  file: FileSystemFileHandle,
  result: JobResult<ExportOutcome>,
): Promise<JobResult<ExportOutcome>> {
  if (!result.ok || !isDownload(file)) return result;
  try {
    await deliver(file);
    return { ok: true, value: { ...result.value, downloaded: true } };
  } catch (error) {
    return {
      ok: false,
      reason: "failed",
      message: t("browser.download.failed", {
        file: file.name,
        reason: error instanceof Error ? error.message : String(error),
      }),
    };
  }
}

/** Settings to draw single frames of `snap` (the sequence's size unless another is given). */
export function frameSettings(
  snap: ExportSnapshot,
  width = snap.width,
  height = snap.height,
): ExportSettings {
  return {
    width,
    height,
    fps: Math.round(snap.fps[0] / snap.fps[1]),
    frameRate: snap.fps,
    videoBitrate: 0,
    audioBitrate: 0,
    background: snap.background,
    luts: snap.luts,
    effects: snap.effects,
    stickers: snap.stickers,
    images: snap.images,
    fonts: snap.fonts,
    textItems: snap.textItems,
    backgroundImages: snap.backgroundImages,
  };
}

/** RGBA rows bottom first (as GL reads them) to a PNG, or another type the canvas encodes. */
export async function encodeImage(
  pixels: Uint8Array,
  width: number,
  height: number,
  type = "image/png",
  quality?: number,
): Promise<Blob> {
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("No 2D canvas to encode the image");
  const image = context.createImageData(width, height);
  const row = width * 4;
  for (let y = 0; y < height; y++)
    image.data.set(pixels.subarray((height - 1 - y) * row, (height - y) * row), y * row);
  context.putImageData(image, 0, 0);
  return canvas.convertToBlob(quality === undefined ? { type } : { type, quality });
}

/** A file the save picker made but nothing was written to. */
async function removeFile(file: FileSystemFileHandle): Promise<void> {
  try {
    await (file as FileSystemFileHandle & { remove?: () => Promise<void> }).remove?.();
  } catch {
    // nothing more to do
  }
}

/** The span of the selected clips in the sequence, if any are selected. */
export function selectionRange(store: ProjectStore, view: ViewStore): ExportRange | null {
  const project = store.project;
  const id = view.get().sequence;
  const sequence = project.sequences.find((s) => s.id === id) ?? project.sequences[0];
  const selected = new Set(view.get().selection);
  let from = Infinity;
  let to = -Infinity;
  for (const track of sequence?.tracks ?? [])
    for (const clip of track.clips)
      if (selected.has(clip.id)) {
        from = Math.min(from, clip.start);
        to = Math.max(to, clip.start + clip.duration);
      }
  return from < to ? { from, to } : null;
}
