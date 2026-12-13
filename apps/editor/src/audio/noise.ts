// Noise reduction in the editor (S8.3, decision 0053): what the noise is like is learned from the
// very sound the effect will hear (the export path's mix, in its own worker, as a job), then the
// effect is added with that profile, or an effect already there gets a new one. One undo step.

import { createId, noiseSubject, type NoiseTarget, type ProjectStore } from "@renderly/core";
import type { Exports } from "../export/exports";
import { t } from "../i18n";

/** How it went, for a toast; nothing to say after a cancel. */
export interface Outcome {
  ok: boolean;
  message: string;
}

/** The chains a command's target stands for, one by one. */
export type NoiseChain = { clips: string[] } | { track: string } | { master: string };

const eachOf = (target: NoiseChain): NoiseTarget[] =>
  "clips" in target ? target.clips.map((clip) => ({ clip })) : [target];

const commandTarget = (target: NoiseTarget): NoiseChain =>
  "clip" in target ? { clips: [target.clip] } : target;

export class NoiseReduction {
  private running = 0;
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly store: ProjectStore,
    private readonly exports: Exports,
  ) {}

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** A noise is being learned. */
  get busy(): boolean {
    return this.running > 0;
  }

  /** Learns the noise of each chain and adds a noise reduction at its start. */
  add(target: NoiseChain): Promise<Outcome> {
    return this.learn(eachOf(target), null);
  }

  /** Learns the noise again for the noise reduction `id` (on one chain). */
  relearn(target: NoiseChain, id: string): Promise<Outcome> {
    return this.learn(eachOf(target), id);
  }

  private changed(by: number): void {
    this.running += by;
    for (const listener of this.listeners) listener();
  }

  private async learn(targets: NoiseTarget[], id: string | null): Promise<Outcome> {
    const available = { available: this.exports.readable };
    const heard = targets.flatMap((target) => {
      const subject = noiseSubject(this.store.project, target, id, available);
      return subject ? [{ target, subject }] : [];
    });
    if (heard.length === 0) return { ok: false, message: t("noise.error.silent") };
    this.changed(1);
    try {
      const { done } = this.exports.measureNoise(
        t("noise.job"),
        heard.map((h) => h.subject),
      );
      const result = await done;
      if (!result.ok)
        return result.reason === "cancelled"
          ? { ok: false, message: "" }
          : { ok: false, message: t("noise.error.failed", { reason: result.message }) };
      const learned = heard.flatMap(({ target }, i) => {
        const profile = result.value[i];
        return profile ? [{ target: commandTarget(target), profile }] : [];
      });
      if (learned.length === 0) return { ok: false, message: t("noise.error.short") };
      let refused = "";
      this.store.transaction(id ? "Learn the noise" : "Add noise reduction", () => {
        for (const { target, profile } of learned) {
          const command = this.store.dispatch(
            id
              ? { type: "audioEffect.set", payload: { target, id, values: {}, profile } }
              : {
                  type: "audioEffect.add",
                  // First in the chain: later effects change the noise, and not always alike.
                  payload: { target, type: "audioNoise", id: createId(), profile, at: 0 },
                },
          );
          if (command.ok) continue;
          refused = command.error.message;
          return false;
        }
        return true;
      });
      if (refused) return { ok: false, message: refused };
      const skipped = targets.length - learned.length;
      return {
        ok: true,
        message:
          skipped > 0
            ? t("noise.done.some", { count: skipped })
            : t(id ? "noise.done.again" : "noise.done"),
      };
    } finally {
      this.changed(-1);
    }
  }
}
