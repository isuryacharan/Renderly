// The pack effects the editor knows (S3.2, S3.4, S3.5). Installed packs are the app's own packs
// (packs/builtin, never pinned, never cached: they ship with the app), the example packs
// (docs/packs/examples), and every pack in this browser's pack cache (OPFS `pack-cache/`, shared
// by all projects, several versions side by side); a pack added here is kept in the cache too.
// The library panel and the add menu offer what is installed. The open project's packs are
// resolved by `ProjectPacks` (project folder, cache, store) and handed in with `setProject`: only
// the copy a project pins runs for it (`effective.ts`), so installing a newer version, or another
// copy of the same version, never changes a clip.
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
import {
  hashOf,
  matchesPin,
  packBytes,
  pinKey,
  savePack,
  verifiedPins,
  type PackFiles,
  type PackPin,
  type PackShelf,
} from "@renderly/packs";
import { browserPackCache } from "@renderly/storage";
import { filterLibrary } from "../luts/filters";
import { effectiveItems, newerItem } from "./effective";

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
const BUILTIN = import.meta.glob("../../../../packs/builtin/*/**/*", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

/** Packs' files by pack folder, with paths from each pack's root. */
function packsIn(
  files: Record<string, string>,
  root: RegExp,
): Record<string, Record<string, string>> {
  const packs: Record<string, Record<string, string>> = {};
  for (const [path, text] of Object.entries(files)) {
    const m = root.exec(path);
    if (!m) continue;
    const [, folder = "", file = ""] = m;
    (packs[folder] ??= {})[file] = text;
  }
  return packs;
}

/** A thing the library panel lists (S3.4): an item of a pack, by kind. */
export interface LibraryEntry {
  /** `pack/item@version`. */
  key: string;
  /** "effect" now; transitions and filters list under their own tabs when they are added. */
  kind: string;
  name: string;
  description: string;
  category: string;
  tags: readonly string[];
  /** The app's own pack (`builtin.*`). */
  builtin: boolean;
}

export class EffectLibrary {
  /** Installed items, by `pack/item@version`. */
  private readonly installed = new Map<string, EffectItemData>();
  /** Installed packs' files, by pin: what projects copy from (also when the cache cannot keep them). */
  private readonly files = new Map<string, PackFiles>();
  /** The open project's pins, and the items it resolved for them. */
  private pins: readonly PackPin[] = [];
  private pinned = new Map<string, EffectItemData>();
  private effective = new Map<string, EffectItemData>();
  private readonly status = new Map<string, EffectStatus>();
  private readonly listeners = new Set<() => void>();
  private version = 0;
  private cache: PackShelf | null = null;
  readonly ready: Promise<void>;

  constructor() {
    this.ready = this.start();
  }

  private async start(): Promise<void> {
    try {
      this.cache = await browserPackCache();
    } catch {
      this.cache = null; // no private file system: installed packs last for this session only
    }
    for (const files of Object.values(packsIn(BUILTIN, /packs\/builtin\/([^/]+)\/(.+)$/))) {
      const problems = await this.install(packBytes(files), { keep: false, builtin: true });
      if (problems.length > 0) console.warn("A shipped pack does not load:", problems);
    }
    for (const files of Object.values(packsIn(EXAMPLES, /docs\/packs\/examples\/([^/]+)\/(.+)$/)))
      await this.install(packBytes(files));
    // Everything installed in this browser before, every version (copies that fail their hash
    // are left out).
    if (this.cache) {
      const pins = await verifiedPins(this.cache).catch(() => []);
      for (const pin of pins) {
        if (this.files.has(pinKey(pin))) continue;
        const files = await this.cache.read(pin).catch(() => null);
        if (files) await this.install(files, { keep: false });
      }
    }
    this.recompute();
  }

  /**
   * Installs a pack: validated, kept in the cache (unless it came from there or is the app's own),
   * its effect items added. Returns the problems when it is not valid. Filters and transitions are other item types;
   * a pack with no effects adds nothing.
   */
  private async install(
    files: PackFiles,
    { keep = true, builtin = false }: { keep?: boolean; builtin?: boolean } = {},
  ): Promise<string[]> {
    // The LUTs tab lists the pack's filter items, if it has any.
    await filterLibrary.install(files, { builtin });
    const loaded = await loadEffectPack(files, { builtin });
    if (!loaded.ok) return loaded.problems;
    const first = loaded.items[0];
    if (!first) return [];
    const pin = { id: first.pack, version: first.version, hash: await hashOf(files) };
    if (keep && this.cache) {
      // A copy already kept is never written again (a pack version never changes in place).
      const kept = await this.cache.read(pin).catch(() => null);
      if (!kept || !(await matchesPin(pin, kept)))
        await savePack(this.cache, pin, files).catch(() => undefined);
    }
    this.files.set(pinKey(pin), files);
    for (const item of loaded.items) {
      const key = effectDataKey(item);
      this.installed.set(key, item);
      this.status.delete(key);
    }
    return [];
  }

  /**
   * Adds a pack from its files (tests, and later Pack Studio and the store), installing it in this
   * browser's cache; the problems when it is not valid.
   */
  async add(files: Readonly<Record<string, string | Uint8Array>>): Promise<string[]> {
    await this.ready;
    const problems = await this.install(packBytes(files));
    this.recompute();
    return problems;
  }

  /** Installed items: what can be added. */
  all(): EffectItemData[] {
    return [...this.installed.values()];
  }

  /** The item effects named `key` run with in the open project; none when it is missing. */
  /** What the library panel lists: every item, the app's own first. */
  entries(): LibraryEntry[] {
    return this.all()
      .map((data) => ({
        key: effectDataKey(data),
        kind: "effect",
        name: data.item.name,
        description: data.item.description ?? "",
        category: data.item.category ?? "other",
        tags: data.item.tags ?? [],
        builtin: data.pack.startsWith("builtin."),
      }))
      .sort((a, b) => Number(b.builtin) - Number(a.builtin));
  }

  get(key: string): EffectItemData | undefined {
    return this.effective.get(key);
  }

  /** Every item the renderer should have, by key. */
  runnable(): ReadonlyMap<string, EffectItemData> {
    return this.effective;
  }

  /** The newest installed version of an item past `version` ("update this clip"). */
  newer(pack: string, item: string, version: string): EffectItemData | undefined {
    return newerItem(this.installed.values(), pack, item, version);
  }

  /** Whether this browser has a pack's files (installed: in memory or in its cache). */
  has(pin: PackPin): boolean {
    return this.files.has(pinKey(pin));
  }

  /** The pack cache as a shelf for resolution: installed packs' files, then the OPFS cache. */
  readonly cacheShelf: PackShelf = {
    name: "cache",
    read: async (pin) => this.files.get(pinKey(pin)) ?? (await this.cache?.read(pin)) ?? null,
  };

  /** The open project's pins and the items resolved for them (ProjectPacks). */
  setProject(pins: readonly PackPin[], pinned: ReadonlyMap<string, EffectItemData>): void {
    this.pins = pins;
    this.pinned = new Map(pinned);
    this.recompute();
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
            const item = this.effective.get(key);
            if (item) out[key] = item;
          }
    return out;
  }

  private recompute(): void {
    this.effective = effectiveItems(this.installed, this.pinned, this.pins);
    this.changed();
  }

  /** What the renderer last said about an item: its error, or its time per frame. */
  statusOf(key: string): EffectStatus | undefined {
    return this.status.get(key);
  }

  /** An item the renderer cannot run. */
  reportError(key: string, message: string): void {
    this.status.set(key, { key, name: this.effective.get(key)?.item.name ?? key, error: message });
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
if (import.meta.env.DEV && typeof window !== "undefined") window.renderlyEffects = effectLibrary;
