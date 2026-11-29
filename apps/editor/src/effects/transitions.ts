// The transitions the editor knows (S3.3): the app's own `builtin.transitions` pack
// (packs/builtin/transitions) and the example transition packs (docs/packs/examples), validated
// once at start. The full library panel is S3.4's; until then the inspector's Transition section
// and the timeline's transition badge pick from this list. Like the effect library, every item
// goes to the renderer (link.ts) and export takes the ones a project uses.

import { effectItemKey, type Project } from "@renderly/core";
import { effectDataKey, loadTransitionPack, type EffectItemData } from "@renderly/engine";
import type { TransitionItem } from "@renderly/packs";
import type { LibraryEntry } from "./library";

const BUILTIN = import.meta.glob("../../../../packs/builtin/transitions/**/*", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

const EXAMPLES = import.meta.glob("../../../../docs/packs/examples/*/**/*", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

/** The builtin.transitions pack's files, with paths from its root. */
export const BUILTIN_TRANSITION_FILES: Record<string, string> = Object.fromEntries(
  Object.entries(BUILTIN).map(([path, text]) => [
    path.replace(/^.*\/packs\/builtin\/transitions\//, ""),
    text,
  ]),
);

/** The example packs' files, by pack folder. */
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

/** The item a transition names, `pack/item@version`. */
export const transitionKey = (t: { pack: string; item: string; version: string }) =>
  effectItemKey(t);

export class TransitionLibrary {
  private readonly items = new Map<string, EffectItemData>();
  private readonly listeners = new Set<() => void>();
  private version = 0;
  readonly ready: Promise<void>;

  constructor() {
    this.ready = this.load();
  }

  private async load(): Promise<void> {
    const builtin = await loadTransitionPack(BUILTIN_TRANSITION_FILES, { builtin: true });
    if (builtin.ok) for (const item of builtin.items) this.items.set(effectDataKey(item), item);
    else console.error(`builtin.transitions: ${builtin.problems.join("; ")}`);
    // Effect and filter packs have no transitions: they add nothing here.
    for (const files of Object.values(examplePacks())) {
      const loaded = await loadTransitionPack(files);
      if (loaded.ok) for (const item of loaded.items) this.items.set(effectDataKey(item), item);
    }
    this.version++;
    for (const listener of this.listeners) listener();
  }

  all(): EffectItemData[] {
    return [...this.items.values()];
  }

  get(key: string): EffectItemData | undefined {
    return this.items.get(key);
  }

  /** What the library's Transitions tab lists: every item, the app's own first. */
  entries(): LibraryEntry[] {
    return this.all()
      .map((data) => ({
        key: effectDataKey(data),
        kind: "transition",
        name: data.item.name,
        description: data.item.description ?? "",
        category: data.item.category ?? "other",
        tags: data.item.tags ?? [],
        builtin: data.pack.startsWith("builtin."),
      }))
      .sort((a, b) => Number(b.builtin) - Number(a.builtin));
  }

  /** The item's file: its name, default length, placement and easing. */
  item(key: string): TransitionItem | undefined {
    return this.items.get(key)?.item as TransitionItem | undefined;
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
