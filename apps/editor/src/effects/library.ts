// The pack effects the editor knows (S3.2): for now the example packs that ship with the app
// (docs/packs/examples), validated and hashed once at start. The full library, the pack cache and
// sideloading arrive with S3.4 and S3.5. The engine link gives every item to the renderer, export
// gives the ones a project uses to the export worker, and the inspector lists them.
//
// It also keeps what the renderer reports about each item: an effect whose shader does not compile
// (skipped, with the reason) and the time per frame of those that ran (a "slow" badge past the
// budget).

import { effectItemKey, type Project } from "@renderly/core";
import {
  effectDataKey,
  loadEffectPack,
  type EffectItemData,
  type EffectStatus,
} from "@renderly/engine";

declare global {
  interface Window {
    /** Dev builds only: the effect library, for the end-to-end checks (they add test packs). */
    renderlyEffects?: EffectLibrary;
  }
}

const EXAMPLES = import.meta.glob("../../../../docs/packs/examples/*/**/*", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

/** The example packs' files, by pack folder, with paths from each pack's root. */
function examplePacks(): Record<string, Record<string, string>> {
  const packs: Record<string, Record<string, string>> = {};
  for (const [path, text] of Object.entries(EXAMPLES)) {
    const m = /docs\/packs\/examples\/([^/]+)\/(.+)$/.exec(path);
    if (!m) continue;
    const [, folder = "", file = ""] = m;
    (packs[folder] ??= {})[file] = text;
  }
  return packs;
}

export class EffectLibrary {
  private readonly items = new Map<string, EffectItemData>();
  private readonly status = new Map<string, EffectStatus>();
  private readonly listeners = new Set<() => void>();
  private version = 0;
  readonly ready: Promise<void>;

  constructor() {
    this.ready = this.loadExamples();
  }

  private async loadExamples(): Promise<void> {
    for (const files of Object.values(examplePacks())) {
      // Filters and transitions are other item types; a pack with no effects adds nothing.
      const loaded = await loadEffectPack(files);
      if (loaded.ok) for (const item of loaded.items) this.items.set(effectDataKey(item), item);
    }
    this.changed();
  }

  /**
   * Adds a pack from its files (tests, and later Pack Studio); the problems when it is not valid.
   */
  async add(files: Readonly<Record<string, string | Uint8Array>>): Promise<string[]> {
    const loaded = await loadEffectPack(files);
    if (!loaded.ok) return loaded.problems;
    for (const item of loaded.items) {
      const key = effectDataKey(item);
      this.items.set(key, item);
      this.status.delete(key);
    }
    this.changed();
    return [];
  }

  all(): EffectItemData[] {
    return [...this.items.values()];
  }

  get(key: string): EffectItemData | undefined {
    return this.items.get(key);
  }

  /** The items the project's effects name, by key (what an export needs). */
  used(project: Project): Record<string, EffectItemData> {
    const out: Record<string, EffectItemData> = {};
    for (const sequence of project.sequences)
      for (const track of sequence.tracks)
        for (const clip of track.clips)
          for (const c of clip.components as { type: string }[]) {
            if (c.type !== "effect") continue;
            const key = effectItemKey(c as unknown as Parameters<typeof effectItemKey>[0]);
            const item = this.items.get(key);
            if (item) out[key] = item;
          }
    return out;
  }

  /** What the renderer last said about an item: its error, or its time per frame. */
  statusOf(key: string): EffectStatus | undefined {
    return this.status.get(key);
  }

  /** An item the renderer cannot run. */
  reportError(key: string, message: string): void {
    this.status.set(key, { key, name: this.items.get(key)?.item.name ?? key, error: message });
    this.changed();
  }

  /** The renderer's report of the items that ran (once a second). */
  reportTimes(statuses: readonly EffectStatus[]): void {
    let changed = false;
    for (const s of statuses) {
      const before = this.status.get(s.key);
      if (before?.error && !s.error) continue;
      if (before?.slow === s.slow && before?.error === s.error && before?.ms === s.ms) continue;
      this.status.set(s.key, s);
      changed = true;
    }
    if (changed) this.changed();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Changes whenever an item or a status changes (for useSyncExternalStore). */
  get revision(): number {
    return this.version;
  }

  private changed(): void {
    this.version++;
    for (const listener of this.listeners) listener();
  }
}

/** The app's one library. */
export const effectLibrary = new EffectLibrary();
if (import.meta.env.DEV) window.renderlyEffects = effectLibrary;
