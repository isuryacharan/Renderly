// The open project's suggestion (S16.2, decision 0062): at most one shadow sequence at a time, from
// when a script starts it until the person accepts or discards it. While it is being worked on,
// only its maker touches it; once proposed it stands still, so what the person looks at is what
// they accept.

import { SequenceDraft } from "./draft";
import type { DispatchResult, ProjectStore } from "./store";

export interface Suggestion {
  readonly draft: SequenceDraft;
  /** What its maker says it does, in their words; empty until it is proposed. */
  readonly note: string;
  /** Finished, and waiting for the person. */
  readonly proposed: boolean;
}

export type SuggestionOutcome = "replaced" | "inserted" | "discarded" | "withdrawn";

export class Suggestions {
  private now: Suggestion | null = null;
  /** What became of the last one. */
  outcome: SuggestionOutcome | null = null;
  private readonly listeners = new Set<() => void>();

  constructor(private readonly store: ProjectStore) {}

  get current(): Suggestion | null {
    return this.now;
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  private set(next: Suggestion | null, outcome: SuggestionOutcome | null): void {
    this.now = next;
    this.outcome = outcome;
    for (const listener of this.listeners) listener();
  }

  /** Starts one from `sequence` as the project is now; null when there is one already. */
  open(sequence: string): Suggestion | null {
    if (this.now) return null;
    this.set(
      { draft: new SequenceDraft(this.store.committed, sequence), note: "", proposed: false },
      null,
    );
    return this.now;
  }

  propose(note: string): void {
    if (this.now && !this.now.proposed) this.set({ ...this.now, note, proposed: true }, null);
  }

  drop(outcome: "discarded" | "withdrawn"): void {
    if (this.now) this.set(null, outcome);
  }

  /** Accepts it in the sequence's place. A refusal (the sequence has changed) leaves it open. */
  replace(): DispatchResult | null {
    const result = this.now?.draft.replace(this.store) ?? null;
    if (result?.ok) this.set(null, "replaced");
    return result;
  }

  /** Accepts it as a compound clip at `at` of `into`. */
  insert(into: string, at: number, name: string): (DispatchResult & { clip?: string }) | null {
    const result = this.now?.draft.insert(this.store, into, at, name) ?? null;
    if (result?.ok) this.set(null, "inserted");
    return result;
  }
}
