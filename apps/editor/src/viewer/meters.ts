// Audio level meters (S2.4). The AudioWorklet keeps the peak of every track and of the master
// since they were last read (@renderly/audio PlaybackCore); the engine link reads them once per
// display frame into a MeterState, which holds what the meters show: the level in decibels,
// falling back at a steady rate, and a clip mark that stays lit for a moment after a peak over
// 0 dB. Meters are canvas, not React: they change every frame.

import type { ThemeId } from "@renderly/ui/tokens";
import { colors } from "@renderly/ui/tokens";
import { cssZoom } from "@renderly/ui/react";
import { onCanvasRestored } from "../gpu/canvas-loss";
import { LOUDNESS_AT } from "@renderly/engine";

/** The meters' scale: from silence at FLOOR_DB to CEILING_DB. */
export const FLOOR_DB = -60;
export const CEILING_DB = 6;
/** How fast a level falls back once the sound is quieter, in dB a second. */
const FALL_DB_PER_SECOND = 24;
/** How long the clip mark stays lit after a peak over 0 dB. */
const CLIP_HOLD_SECONDS = 1.5;

const toDb = (peak: number) => (peak > 0 ? Math.max(FLOOR_DB, 20 * Math.log10(peak)) : FLOOR_DB);

interface Level {
  db: number;
  /** Seconds the clip mark stays lit. */
  clip: number;
}

export class MeterState {
  readonly master: [Level, Level] = [
    { db: FLOOR_DB, clip: 0 },
    { db: FLOOR_DB, clip: 0 },
  ];
  private readonly tracks = new Map<string, Level>();
  /**
   * Loudness of what has played since playback started (S8.1), as the worklet publishes it:
   * LUFS, LU and dBTP, -Infinity until there is enough sound to measure.
   */
  readonly loudness = {
    momentary: -Infinity,
    shortTerm: -Infinity,
    integrated: -Infinity,
    range: -Infinity,
    truePeak: -Infinity,
  };
  /** Bumped when anything shown changed, so meters redraw only then. */
  version = 0;

  /** Takes the peaks since the last read ([master L, master R, track 0, ...]) and zeroes them. */
  update(levels: Float32Array, trackIds: readonly string[], seconds: number): void {
    let changed = false;
    const step = (level: Level, peak: number) => {
      const db = toDb(peak);
      const before = level.db;
      level.db = Math.max(db, level.db - FALL_DB_PER_SECOND * seconds);
      const clip = level.clip;
      level.clip = peak > 1 ? CLIP_HOLD_SECONDS : Math.max(0, level.clip - seconds);
      if (level.db !== before || level.clip > 0 !== clip > 0) changed = true;
    };
    step(this.master[0], levels[0] ?? 0);
    step(this.master[1], levels[1] ?? 0);
    const seen = new Set<string>();
    trackIds.forEach((id, i) => {
      seen.add(id);
      let level = this.tracks.get(id);
      if (!level) this.tracks.set(id, (level = { db: FLOOR_DB, clip: 0 }));
      step(level, levels[2 + i] ?? 0);
    });
    for (const [id, level] of this.tracks)
      if (!seen.has(id)) {
        step(level, 0);
        if (level.db === FLOOR_DB && level.clip === 0) this.tracks.delete(id);
      }
    // The peaks are zeroed once read; the loudness slots are values the worklet keeps.
    levels.fill(0, 0, LOUDNESS_AT);
    const l = this.loudness;
    const next = {
      momentary: levels[LOUDNESS_AT] ?? -Infinity,
      shortTerm: levels[LOUDNESS_AT + 1] ?? -Infinity,
      integrated: levels[LOUDNESS_AT + 2] ?? -Infinity,
      range: levels[LOUDNESS_AT + 3] ?? -Infinity,
      truePeak: levels[LOUDNESS_AT + 4] ?? -Infinity,
    };
    for (const key of Object.keys(next) as (keyof typeof next)[])
      if (Math.round(l[key] * 10) !== Math.round(next[key] * 10)) {
        l[key] = next[key];
        changed = true;
      }
    if (changed) this.version++;
  }

  track(id: string): Level {
    return this.tracks.get(id) ?? { db: FLOOR_DB, clip: 0 };
  }
}

/** Where `db` sits on the meter, 0 (silence) to 1 (the ceiling). */
export function meterFraction(db: number): number {
  return Math.min(1, Math.max(0, (db - FLOOR_DB) / (CEILING_DB - FLOOR_DB)));
}

/**
 * Draws one horizontal meter bar in (x, y, w, h): a groove track, the level in meter colour up to
 * -6 dB, meter-hot to 0 dB and danger above, and a danger mark at the end while it has clipped.
 */
export function drawMeter(
  ctx: CanvasRenderingContext2D,
  theme: ThemeId,
  x: number,
  y: number,
  w: number,
  h: number,
  level: Level,
): void {
  const c = colors[theme];
  ctx.fillStyle = c.groove;
  ctx.fillRect(x, y, w, h);
  const at = (db: number) => x + meterFraction(db) * w;
  const end = at(level.db);
  const hot = at(-6);
  const zero = at(0);
  if (end > x) {
    ctx.fillStyle = c.meter;
    ctx.fillRect(x, y, Math.min(end, hot) - x, h);
  }
  if (end > hot) {
    ctx.fillStyle = c.meterHot;
    ctx.fillRect(hot, y, Math.min(end, zero) - hot, h);
  }
  if (end > zero) {
    ctx.fillStyle = c.danger;
    ctx.fillRect(zero, y, end - zero, h);
  }
  if (level.clip > 0) {
    ctx.fillStyle = c.danger;
    ctx.fillRect(x + w - 2, y, 2, h);
  }
}

/**
 * A canvas that draws one or more meter bars stacked (the master's left and right, or one track),
 * redrawn on its own display-frame loop only when the levels or the theme changed.
 */
export function attachMeter(
  canvas: HTMLCanvasElement,
  state: () => MeterState | null,
  levels: (state: MeterState) => Level[],
  theme: () => ThemeId,
): () => void {
  let frame = 0;
  let drawn = "";
  const loop = () => {
    frame = requestAnimationFrame(loop);
    const meters = state();
    // Device pixels per CSS pixel, the interface scale's zoom included (checked every frame,
    // so a scale change redraws at the new size).
    const dpr = (devicePixelRatio || 1) * cssZoom(canvas);
    const width = Math.round(canvas.clientWidth * dpr);
    const height = Math.round(canvas.clientHeight * dpr);
    const key = `${meters?.version ?? -1}:${theme()}:${width}x${height}`;
    if (key === drawn || width === 0 || height === 0) return;
    drawn = key;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, width, height);
    const bars = meters ? levels(meters) : [{ db: FLOOR_DB, clip: 0 }];
    const gap = bars.length > 1 ? Math.max(1, Math.round(dpr)) : 0;
    const bar = (height - gap * (bars.length - 1)) / bars.length;
    bars.forEach((level, i) => drawMeter(ctx, theme(), 0, i * (bar + gap), width, bar, level));
  };
  frame = requestAnimationFrame(loop);
  // A graphics reset blanks the canvas: draw it again.
  const stop = onCanvasRestored(canvas, () => (drawn = ""));
  return () => {
    cancelAnimationFrame(frame);
    stop();
  };
}
