// How the preview's GPU context is doing (decision record 0021). A context is lost when the
// browser's graphics process stops (a driver fault, too little graphics memory, a driver update)
// and normally comes back within a moment, when the engine draws the picture again. Two things
// need words for the person:
// - losses that keep happening (LIMIT within WINDOW_MS): the preview drops to a lower quality to
//   ask less of the graphics processor, and the viewer says so and what to try;
// - a context that does not come back within GIVE_UP_MS: the browser has turned graphics off for
//   the page (after repeated crashes it does so until it is restarted). The picture cannot be
//   drawn; the project is safe and editing still works.

export type GpuState =
  /** Nothing to say. */
  | "ok"
  /** Lost a moment ago; the picture comes back by itself. */
  | "lost"
  /** Lost several times in a short while: preview quality is lowered (said for a while). */
  | "unstable"
  /** Lost and not back: the browser has turned graphics off for this page. */
  | "gone";

export const WINDOW_MS = 120_000;
export const LIMIT = 3;
export const GIVE_UP_MS = 6_000;
/** How long the notice about repeated losses stays after the last one. */
export const NOTICE_MS = 20_000;

export class GpuHealth {
  private losses: number[] = [];
  private lostAt: number | null = null;
  private unstable = false;
  /** Every loss since the editor opened (the checks read it). */
  total = 0;

  constructor(private readonly now: () => number = () => performance.now()) {}

  /** The context was lost. */
  lost(): GpuState {
    const now = this.now();
    this.total++;
    this.lostAt = now;
    this.losses = [...this.losses.filter((t) => now - t < WINDOW_MS), now];
    if (this.losses.length >= LIMIT) this.unstable = true;
    return this.state;
  }

  /** The context came back. */
  restored(): GpuState {
    this.lostAt = null;
    return this.state;
  }

  /** Whether the context is lost now (whatever the viewer says about earlier losses). */
  get lostNow(): boolean {
    return this.lostAt !== null;
  }

  /** Losses within the window, as of now. */
  get recent(): number {
    const now = this.now();
    return this.losses.filter((t) => now - t < WINDOW_MS).length;
  }

  get state(): GpuState {
    if (this.lostAt !== null && this.now() - this.lostAt >= GIVE_UP_MS) return "gone";
    const last = this.losses[this.losses.length - 1] ?? -Infinity;
    if (this.unstable && this.now() - last < NOTICE_MS) return "unstable";
    if (this.lostAt !== null) return "lost";
    return "ok";
  }

  /** Once unstable, the preview stays at a lower quality for the rest of the session. */
  get lowerQuality(): boolean {
    return this.unstable;
  }
}
