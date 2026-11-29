// What the editor knows about each media item's file right now: being checked, offline (and
// why), or online with the File to read. Worked out when a project opens and never stored. The
// bin fills it in; the timeline reads it for offline clips and thumbnails.

import type { OfflineReason } from "@renderly/storage";
import { useSyncExternalStore } from "react";

export type MediaState =
  | { status: "checking" }
  | { status: "offline"; reason: OfflineReason }
  | { status: "online"; file: File; unsupported?: string };

export class MediaStatus {
  private states = new Map<string, MediaState>();
  /** Why an item's sound cannot play, from probing (the bin) or the audio decoder (the engine link). */
  private sounds = new Map<string, string>();
  private readonly listeners = new Set<() => void>();

  get(id: string): MediaState | undefined {
    return this.states.get(id);
  }

  /** Why the item's sound cannot play, or undefined when it plays (or has none). */
  soundProblem(id: string): string | undefined {
    return this.sounds.get(id);
  }

  soundProblems(): ReadonlyMap<string, string> {
    return this.sounds;
  }

  setSoundProblem(id: string, reason: string | undefined): void {
    if (this.sounds.get(id) === reason) return;
    this.sounds = new Map(this.sounds);
    if (reason === undefined) this.sounds.delete(id);
    else this.sounds.set(id, reason);
    for (const listener of this.listeners) listener();
  }

  /** Every state, as an immutable map (a new map after each change). */
  all(): ReadonlyMap<string, MediaState> {
    return this.states;
  }

  set(id: string, state: MediaState): void {
    this.states = new Map(this.states).set(id, state);
    for (const listener of this.listeners) listener();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

export function useMediaStates(status: MediaStatus): ReadonlyMap<string, MediaState> {
  return useSyncExternalStore(
    (listener) => status.subscribe(listener),
    () => status.all(),
  );
}

/** Why each item's sound cannot play, as an immutable map (a new map after each change). */
export function useSoundProblems(status: MediaStatus): ReadonlyMap<string, string> {
  return useSyncExternalStore(
    (listener) => status.subscribe(listener),
    () => status.soundProblems(),
  );
}
