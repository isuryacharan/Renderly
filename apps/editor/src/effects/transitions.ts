// The transitions the editor knows (S3.3; on demand since 2026-11-30): the transition items of
// the app's pack catalogue (catalogue.ts: the app's own `builtin.transitions` and the example
// packs), listed from its index, and loaded when their pack arrives: when one is hovered, or used
// by the open project (adding one uses it; `ProjectPacks` asks for the packs a project uses).
// Adding one needs only its index entry (`info`). Like the effect library, every loaded item goes
// to the renderer (link.ts) and export takes the ones a project uses.

import { effectItemKey, type Project } from "@renderly/core";
import { effectDataKey, loadTransitionPack, type EffectItemData } from "@renderly/engine";
import type { PackFiles, TransitionItem } from "@renderly/packs";
import { catalogue as appCatalogue, type Catalogue } from "./catalogue";
import type { LibraryEntry } from "./library";

/** The item a transition names, `pack/item@version`. */
export const transitionKey = (t: { pack: string; item: string; version: string }) =>
  effectItemKey(t);

/** What adding a transition needs, known from the index before its pack is here. */
export interface TransitionInfo {
  pack: string;
  item: string;
  version: string;
  /** The pack's content hash, "" for the app's own (never pinned). */
  hash: string;
  name: string;
  defaultDuration: number;
  overlap: boolean;
  easing: TransitionItem["easing"];
}

/** A transition the library lists (its Transitions tab). */
export type TransitionEntry = LibraryEntry;

export class TransitionLibrary {
  private readonly items = new Map<string, EffectItemData>();
  private readonly listeners = new Set<() => void>();
  private version = 0;
  readonly ready: Promise<void>;

  constructor(private readonly catalogue: Catalogue = appCatalogue) {
    this.ready = catalogue.ready.then(() => this.changed());
    catalogue.onPack((files, pack) => this.install(files, pack.builtin));
  }

  /** Adds a pack's transitions (none when it has none, or does not validate). */
  async install(files: PackFiles, builtin = false): Promise<void> {
    const loaded = await loadTransitionPack(files, { builtin });
    if (!loaded.ok) {
      if (builtin) console.error(`A shipped pack does not load: ${loaded.problems.join("; ")}`);
      return;
    }
    if (loaded.items.length === 0) return;
    for (const item of loaded.items) this.items.set(effectDataKey(item), item);
    this.changed();
  }

  /** Loaded transitions: what the renderer is given. */
  all(): EffectItemData[] {
    return [...this.items.values()];
  }

  /**
   * What the library's Transitions tab and the inspector list: every transition of the catalogue
   * (loaded or not) and every other loaded one (a pack a project pins), the app's own first.
   */
  entries(): TransitionEntry[] {
    const out = new Map<string, TransitionEntry>();
    for (const i of this.catalogue.items()) {
      if (i.kind !== "transition") continue;
      out.set(i.key, {
        key: i.key,
        kind: "transition",
        name: i.name,
        description: i.description ?? "",
        category: i.category ?? "other",
        tags: i.tags ?? [],
        builtin: i.pack.startsWith("builtin."),
        ...(i.thumbnail ? { thumbnail: this.catalogue.url(i.thumbnail) } : {}),
        ...(i.preview ? { preview: this.catalogue.url(i.preview) } : {}),
      });
    }
    for (const data of this.all()) {
      const key = effectDataKey(data);
      if (out.has(key)) continue;
      out.set(key, {
        key,
        kind: "transition",
        name: data.item.name,
        description: data.item.description ?? "",
        category: data.item.category ?? "other",
        tags: data.item.tags ?? [],
        builtin: data.pack.startsWith("builtin."),
      });
    }
    return [...out.values()].sort((a, b) => Number(b.builtin) - Number(a.builtin));
  }

  get(key: string): EffectItemData | undefined {
    return this.items.get(key);
  }

  /** The item's file: its name, default length, placement and easing (once loaded). */
  item(key: string): TransitionItem | undefined {
    return this.items.get(key)?.item as TransitionItem | undefined;
  }

  /** What adding a transition needs: from its loaded item, else from the index. */
  info(key: string): TransitionInfo | undefined {
    const data = this.items.get(key);
    const loaded = data?.item as TransitionItem | undefined;
    if (data && loaded)
      return {
        pack: data.pack,
        item: loaded.id,
        version: data.version,
        hash: data.hash,
        name: loaded.name,
        defaultDuration: loaded.defaultDuration,
        overlap: loaded.overlap,
        easing: loaded.easing,
      };
    const entry = this.catalogue.item(key);
    const pack = entry && this.catalogue.pack(entry.pack, entry.version);
    if (!entry || !pack || entry.kind !== "transition" || !entry.transition) return undefined;
    return {
      pack: entry.pack,
      item: entry.item,
      version: entry.version,
      hash: pack.builtin ? "" : pack.hash,
      name: entry.name,
      defaultDuration: entry.transition.defaultDuration,
      overlap: entry.transition.overlap,
      easing: entry.transition.easing as TransitionItem["easing"],
    };
  }

  /** Makes sure a transition's pack is here (fetched once if needed). */
  async load(key: string): Promise<EffectItemData | undefined> {
    await this.ready;
    const known = this.items.get(key);
    if (known) return known;
    const entry = this.catalogue.item(key);
    if (!entry) return undefined;
    const loaded = await this.catalogue.load(entry.pack, entry.version);
    if (!loaded.ok) return undefined;
    await this.install(loaded.files, loaded.pack.builtin);
    return this.items.get(key);
  }

  /** The items the project's transitions name, by key (what an export needs). */
  used(project: Project): Record<string, EffectItemData> {
    const out: Record<string, EffectItemData> = {};
    for (const sequence of project.sequences)
      for (const track of sequence.tracks)
        for (const clip of track.clips)
          for (const c of clip.components as { type: string }[]) {
            if (c.type !== "transitionOut") continue;
            const key = transitionKey(c as unknown as Parameters<typeof transitionKey>[0]);
            const item = this.items.get(key);
            if (item) out[key] = item;
          }
    return out;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Changes whenever the list changes (for useSyncExternalStore). */
  get revision(): number {
    return this.version;
  }

  private changed(): void {
    this.version++;
    for (const listener of this.listeners) listener();
  }
}

declare global {
  interface Window {
    /** Dev builds only: the transition library, for the end-to-end checks. */
    renderlyTransitions?: TransitionLibrary;
  }
}

/** The app's one transition library. */
export const transitionLibrary = new TransitionLibrary();
if (import.meta.env.DEV && typeof window !== "undefined")
  window.renderlyTransitions = transitionLibrary;

/** The crossfade: what "Add transition" puts on a cut. */
export const DEFAULT_TRANSITION = "builtin.transitions/crossfade@1.0.0";
