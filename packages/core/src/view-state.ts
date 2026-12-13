// View state: where the user is looking, not what the project is. Playhead, zoom, scroll and
// selection change constantly and are never part of undo or the saved project.

import type { Project } from "./schema";

/**
 * One step into a compound clip (decision 0041): the sequence it was opened from, the compound
 * clip, and where the person was looking there, to go back to.
 */
export interface NestLevel {
  sequence: string;
  clip: string;
  playhead: number;
  zoom: number;
  scroll: { t: number; y: number };
  /** The playhead the nested sequence opened at: unmoved, leaving restores `playhead` exactly. */
  entered: number;
}

export interface ViewState {
  /** Sequence on screen: the project's main one, or a compound clip's while it is open. */
  sequence: string | null;
  /** The way back from an open compound clip, outermost first; empty on the main sequence. */
  nest: readonly NestLevel[];
  /** Playhead, in flicks. */
  playhead: number;
  /** Timeline zoom: flicks per pixel. */
  zoom: number;
  /** Timeline scroll: the time at the left edge, in flicks, and the track rows' offset, in pixels. */
  scroll: { t: number; y: number };
  /** Selected ids (clips, markers, tracks). */
  selection: readonly string[];
  /** True while the playhead is being dragged: the viewer shows quick pictures until it rests. */
  scrubbing: boolean;
  /** A time the viewer shows instead of the playhead, such as the edge frame while trimming. */
  peek: number | null;
  /** True while the sequence is playing. */
  playing: boolean;
  /** Playback loops over the selected clips' span, or the whole sequence when none are selected. */
  loop: boolean;
  /**
   * A library item the viewer shows instead of the sequence (source preview, S2.9), and the
   * sequence's playhead to return to. While it is set, `playhead` is a time in the item.
   */
  source: { media: string; resume: number } | null;
  /**
   * A suggestion the viewer shows instead of the project (S16.2): the document its hidden copy of
   * `sequence` is in. The timeline goes on showing the project.
   */
  suggestion: { project: Project; sequence: string } | null;
  /**
   * Record mode (S5.2): a change in the inspector or the viewer keys the property at the
   * playhead. Off whenever a project opens (a new view store starts with it off).
   */
  record: boolean;
}

export const INITIAL_VIEW: ViewState = {
  sequence: null,
  nest: [],
  playhead: 0,
  zoom: 705_600_000 / 100, // 100 pixels a second
  scroll: { t: 0, y: 0 },
  selection: [],
  scrubbing: false,
  peek: null,
  playing: false,
  loop: false,
  source: null,
  suggestion: null,
  record: false,
};

export class ViewStore {
  private state: ViewState;
  private readonly listeners = new Set<() => void>();

  constructor(initial: Partial<ViewState> = {}) {
    this.state = { ...INITIAL_VIEW, ...initial };
  }

  get(): ViewState {
    return this.state;
  }

  /** Merges `change` into the view state and tells subscribers when anything differs. */
  set(change: Partial<ViewState>): void {
    const next = { ...this.state, ...change };
    const keys = Object.keys(change) as (keyof ViewState)[];
    if (keys.every((key) => Object.is(next[key], this.state[key]))) return;
    this.state = next;
    for (const listener of this.listeners) listener();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Calls `listener` when the selected value changes. */
  select<T>(
    selector: (state: ViewState) => T,
    listener: (value: T) => void,
    equals = Object.is,
  ): () => void {
    let last = selector(this.state);
    return this.subscribe(() => {
      const next = selector(this.state);
      if (!equals(next, last)) {
        last = next;
        listener(next);
      }
    });
  }
}
