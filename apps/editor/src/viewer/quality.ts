// Preview quality (S2.11): full, 1/2 or 1/4 of the sequence size, chosen by the person or left on
// Auto, which drops a step when playback cannot keep up and comes back when it can.
//
// The rule, read from the engine's stats report (once a second):
// - A report is "struggling" while playing when frames were dropped or shown late in it: at least
//   DROP_PER_SECOND of them together, or the slowest layer under 85% of the sequence's rate.
// - Two struggling reports in a row drop one step (full → 1/2 → 1/4).
// - RECOVER_SECONDS of smooth playback at a reduced size go back up one step. A step up that
//   struggles again within PROBATION_SECONDS doubles the time needed before the next try (up to
//   MAX_RECOVER_SECONDS), so a machine on the edge does not flip back and forth.
// - The report after a change is ignored: rebuilding the targets costs a frame or two.
// Paused time counts for nothing either way. Export never reads this: it renders full size in its
// own worker.

import type { PreviewScale, RenderStats } from "@renderly/engine";

export type QualitySetting = "auto" | PreviewScale;

const STEPS: readonly PreviewScale[] = [1, 0.5, 0.25];
const DROP_PER_SECOND = 3;
const SLOW_FRACTION = 0.85;
const RECOVER_SECONDS = 8;
const MAX_RECOVER_SECONDS = 64;
const PROBATION_SECONDS = 10;

export class AutoQuality {
  scale: PreviewScale;
  private lastDropped = 0;
  private lastLate = 0;
  private struggling = 0;
  private smooth = 0;
  private recoverAfter = RECOVER_SECONDS;
  /** Seconds of playback since the last step up (null: not on probation). */
  private sinceStepUp: number | null = null;
  private skipNext = false;

  /**
   * `start` is the size Auto begins at: full, or less on a low-spec device (the device profile's
   * `previewScaleStart`, decision 0022). It still goes up to full when playback is smooth.
   */
  constructor(private start: PreviewScale = 1) {
    this.scale = start;
  }

  /** Starts over (the setting changed to Auto, or a new sequence); `start` replaces the old one. */
  reset(start: PreviewScale = this.start): void {
    this.start = start;
    this.scale = start;
    this.struggling = this.smooth = 0;
    this.recoverAfter = RECOVER_SECONDS;
    this.sinceStepUp = null;
    this.skipNext = false;
  }

  /**
   * Reads one stats report; returns the new scale when it changed. `fps` is the sequence's
   * frame rate, `seconds` the report interval.
   */
  update(stats: RenderStats, fps: number, seconds = 1): PreviewScale | null {
    // Totals restart with each play.
    const dropped =
      stats.dropped < this.lastDropped ? stats.dropped : stats.dropped - this.lastDropped;
    const late = stats.late < this.lastLate ? stats.late : stats.late - this.lastLate;
    this.lastDropped = stats.dropped;
    this.lastLate = stats.late;
    if (!stats.playing) {
      this.struggling = 0;
      return null;
    }
    if (this.skipNext) {
      this.skipNext = false;
      return null;
    }
    const bad =
      dropped + late >= DROP_PER_SECOND * seconds ||
      (stats.fps > 0 && stats.fps < fps * SLOW_FRACTION);
    if (this.sinceStepUp !== null) this.sinceStepUp += seconds;
    if (bad) {
      this.smooth = 0;
      this.struggling++;
      if (this.struggling < 2) return null;
      this.struggling = 0;
      if (this.sinceStepUp !== null && this.sinceStepUp <= PROBATION_SECONDS)
        this.recoverAfter = Math.min(MAX_RECOVER_SECONDS, this.recoverAfter * 2);
      this.sinceStepUp = null;
      return this.step(1);
    }
    this.struggling = 0;
    if (this.sinceStepUp !== null && this.sinceStepUp > PROBATION_SECONDS) this.sinceStepUp = null;
    if (this.scale === 1) return null;
    this.smooth += seconds;
    if (this.smooth < this.recoverAfter) return null;
    this.smooth = 0;
    this.sinceStepUp = 0;
    return this.step(-1);
  }

  private step(direction: 1 | -1): PreviewScale | null {
    const index = STEPS.indexOf(this.scale) + direction;
    const next = STEPS[Math.min(STEPS.length - 1, Math.max(0, index))] as PreviewScale;
    if (next === this.scale) return null;
    this.scale = next;
    this.skipNext = true;
    return next;
  }
}

const KEY = "renderly:preview-quality:v1";

/**
 * The person's choice, kept in this browser. Without one it is Auto, except in an automated
 * browser (`navigator.webdriver`), which starts at Full: the end-to-end checks read the preview's
 * pixels at the sequence size, and a slow CI machine would otherwise drop the size under them.
 * The checks of Auto itself save "auto" first.
 */
export function savedQuality(): QualitySetting {
  try {
    const saved = localStorage.getItem(KEY);
    if (saved === "auto") return "auto";
    if (saved === "1" || saved === "0.5" || saved === "0.25") return Number(saved) as PreviewScale;
  } catch {
    // private mode
  }
  return typeof navigator !== "undefined" && navigator.webdriver ? 1 : "auto";
}

export function saveQuality(setting: QualitySetting): void {
  try {
    localStorage.setItem(KEY, String(setting));
  } catch {
    // private mode: the choice lasts for this page only
  }
}
