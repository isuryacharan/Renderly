// Loudness in the editor (S8.1): measuring the mix or selected clips as a job (the export path's
// mix, in its own worker) and normalising them through the loudness commands. The target and
// ceiling people chose are kept in this browser; the last measurement of the mix is kept while
// the mix it measured is unchanged.

import {
  audioGraphHash,
  clipSubject,
  LOUDNESS_PRESETS,
  masterSubject,
  type Clip,
  type JobResult,
  type LoudnessSubject,
  type ProjectStore,
  type Sequence,
  type ViewStore,
} from "@renderly/core";
import type { LoudnessResult } from "@renderly/engine";
import { t } from "../i18n";
import type { Exports } from "../export/exports";

export interface LoudnessChoice {
  /** LUFS. */
  target: number;
  /** dBTP. */
  ceiling: number;
}

const KEY = "renderly:loudness:v1";
const DEFAULT: LoudnessChoice = { target: -16, ceiling: -1 };

/** The target and ceiling last chosen in this browser (the podcast preset at first). */
export function readChoice(): LoudnessChoice {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "null") as {
      version?: number;
      target?: unknown;
      ceiling?: unknown;
    } | null;
    const target = raw?.target;
    const ceiling = raw?.ceiling;
    if (
      raw?.version === 1 &&
      typeof target === "number" &&
      target >= -50 &&
      target <= 0 &&
      typeof ceiling === "number" &&
      ceiling >= -20 &&
      ceiling <= 0
    )
      return { target, ceiling };
  } catch {
    // storage blocked or garbled: the default
  }
  return { ...DEFAULT };
}

export function saveChoice(choice: LoudnessChoice): void {
  try {
    localStorage.setItem(KEY, JSON.stringify({ version: 1, ...choice }));
  } catch {
    // a choice not kept is not a failure
  }
}

/** The preset a choice matches, if any. */
export const presetOf = (choice: LoudnessChoice) =>
  LOUDNESS_PRESETS.find((p) => p.target === choice.target && p.ceiling === choice.ceiling) ?? null;

/** How an operation ended, in words for a toast. */
export type LoudnessOutcome = { ok: true; message: string } | { ok: false; message: string };

/** One decimal, with a real minus sign. */
export const decibels = (value: number): string =>
  Number.isFinite(value) ? value.toFixed(1).replace("-", "−") : "–";

export const gainWords = (gain: number) => (gain > 0 ? "+" : "") + decibels(gain);

export class Loudness {
  private mix: { key: string; result: LoudnessResult } | null = null;
  private running = false;
  private readonly listeners = new Set<() => void>();
  choice: LoudnessChoice = readChoice();

  constructor(
    private readonly store: ProjectStore,
    private readonly view: ViewStore,
    private readonly exports: Exports,
  ) {}

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }

  /** A measurement or normalisation is running. */
  get busy(): boolean {
    return this.running;
  }

  setChoice(choice: LoudnessChoice): void {
    this.choice = choice;
    saveChoice(choice);
    this.changed();
  }

  sequence(): Sequence | undefined {
    const project = this.store.project;
    const id = this.view.get().sequence;
    return project.sequences.find((s) => s.id === id) ?? project.sequences[0];
  }

  private mixSubject(): LoudnessSubject | null {
    const sequence = this.sequence();
    if (!sequence) return null;
    return masterSubject(this.store.project, sequence.id, { available: this.exports.readable });
  }

  private keyOf(subject: LoudnessSubject): string {
    return `${audioGraphHash(subject.graph)}:${subject.from}:${subject.to}`;
  }

  /** The last measurement of the mix, while the mix is as it was then. */
  mixReading(): LoudnessResult | null {
    const subject = this.mixSubject();
    return subject && this.mix?.key === this.keyOf(subject) ? this.mix.result : null;
  }

  /** Selected clips whose sound plays, with what each is measured over. */
  selectedSubjects(): { clip: Clip; subject: LoudnessSubject }[] {
    const sequence = this.sequence();
    if (!sequence) return [];
    const selected = new Set(this.view.get().selection);
    return sequence.tracks
      .filter((track) => !track.locked)
      .flatMap((track) => track.clips.filter((clip) => selected.has(clip.id)))
      .flatMap((clip) => {
        const subject = clipSubject(this.store.project, sequence.id, clip.id, {
          available: this.exports.readable,
        });
        return subject ? [{ clip, subject }] : [];
      });
  }

  private async run<R>(work: () => Promise<R>): Promise<R> {
    this.running = true;
    this.changed();
    try {
      return await work();
    } finally {
      this.running = false;
      this.changed();
    }
  }

  private failure(result: JobResult<unknown>): LoudnessOutcome | null {
    if (result.ok) return null;
    if (result.reason === "cancelled") return { ok: false, message: "" };
    return { ok: false, message: t("loudness.error.measure", { reason: result.message }) };
  }

  /** Measures the mix; its reading is kept for the dialog. */
  measureMix(): Promise<LoudnessOutcome & { result?: LoudnessResult }> {
    return this.run(async () => {
      const subject = this.mixSubject();
      if (!subject) return { ok: false, message: t("loudness.error.noSequence") };
      const key = this.keyOf(subject);
      const { done } = this.exports.measureLoudness(t("loudness.job.mix"), [subject]);
      const result = await done;
      const failed = this.failure(result);
      if (failed || !result.ok) return failed ?? { ok: false, message: "" };
      const reading = result.value[0] as LoudnessResult;
      this.mix = { key, result: reading };
      return {
        ok: true,
        result: reading,
        message: t("loudness.done.measured", { integrated: decibels(reading.integrated) }),
      };
    });
  }

  /** Measures the mix (without its own normalisation) and normalises it to the choice. */
  async normalizeMix(): Promise<LoudnessOutcome> {
    const measured = await this.measureMix();
    if (!measured.ok || !measured.result) return measured;
    const reading = measured.result;
    if (!Number.isFinite(reading.integrated))
      return { ok: false, message: t("loudness.error.silent") };
    const sequence = this.sequence();
    if (!sequence) return { ok: false, message: t("loudness.error.noSequence") };
    const { target, ceiling } = this.choice;
    const dispatched = this.store.dispatch({
      type: "loudness.normalizeMaster",
      payload: {
        sequence: sequence.id,
        measured: reading.integrated,
        truePeak: reading.truePeak,
        range: reading.range,
        target,
        ceiling,
      },
    });
    if (!dispatched.ok) return { ok: false, message: dispatched.error.message };
    const gain = this.sequence()?.loudness?.gain ?? 0;
    return { ok: true, message: t("loudness.done.mix", { target, gain: gainWords(gain) }) };
  }

  /** Measures each selected clip alone and normalises them all in one undo step. */
  normalizeClips(): Promise<LoudnessOutcome> {
    return this.run(async () => {
      const chosen = this.selectedSubjects();
      if (chosen.length === 0) return { ok: false, message: t("loudness.error.noClips") };
      const { done } = this.exports.measureLoudness(
        t("loudness.job.clips", { count: chosen.length }),
        chosen.map((c) => c.subject),
      );
      const result = await done;
      const failed = this.failure(result);
      if (failed || !result.ok) return failed ?? { ok: false, message: "" };
      const readings = chosen.flatMap(({ clip }, i) => {
        const r = result.value[i];
        return r && Number.isFinite(r.integrated)
          ? [{ clip: clip.id, measured: r.integrated, truePeak: r.truePeak, range: r.range }]
          : [];
      });
      if (readings.length === 0) return { ok: false, message: t("loudness.error.silent") };
      const { target, ceiling } = this.choice;
      const dispatched = this.store.dispatch({
        type: "loudness.normalizeClips",
        payload: { clips: readings, target, ceiling },
      });
      if (!dispatched.ok) return { ok: false, message: dispatched.error.message };
      return {
        ok: true,
        message: t("loudness.done.clips", { count: readings.length, target }),
      };
    });
  }
}
