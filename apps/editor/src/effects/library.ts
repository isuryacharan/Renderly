// The pack effects the editor knows (S3.2, S3.4, S3.5; on demand since 2026-11-30). What the
// library lists comes from the app's pack catalogue (catalogue.ts): the app's own packs
// (packs/builtin, never pinned) and the example packs (docs/packs/examples), named in a small
// index, plus every other pack in this browser's pack cache (OPFS `pack-cache/`, shared by all
// projects, several versions side by side; a pack added here is kept there too). A catalogue
// pack's files are fetched when an item of it is first hovered or used by the open project
// (applying one uses it), then kept in the cache; until then an item is only its index entry
// (`info`). The open project's packs are resolved by `ProjectPacks` (project folder, cache, the
// app, the store) and handed in with `setProject`: only the copy a project pins runs for it
// (`effective.ts`), so installing a newer version, or another copy of the same version, never
// changes a clip.
//
// It also keeps what the renderer reports about each item: an effect whose shader does not compile
// (skipped, with the reason) and the time per frame of those that ran (a "slow" badge past the
// budget).

import { effectItemKey, ITEM_COMPONENTS, type Project } from "@renderly/core";
import {
  effectDataKey,
  loadEffectPack,
  type EffectItemData,
  type EffectStatus,
} from "@renderly/engine";
import {
  hashOf,
  loadPackFromFiles,
  matchesPin,
  packBytes,
  pinKey,
  savePack,
  verifiedPins,
  type PackFiles,
  type PackPin,
  type PackShelf,
} from "@renderly/packs";
import { catalogue as appCatalogue, type Catalogue } from "./catalogue";
import { filterLibrary } from "../luts/filters";
import { itemLibrary } from "../items/library";
import { effectiveItems, newerItem } from "./effective";

declare global {
  interface Window {
    /** Dev builds only: the effect library, for the end-to-end checks (they add test packs). */
    renderlyEffects?: EffectLibrary;
  }
}

/** A thing the library panel lists (S3.4): an item of a pack, by kind. */
export interface LibraryEntry {
  /** `pack/item@version`. */
  key: string;
  /** "effect" or "generator" here; transitions and filters list under their own tabs when they are added. */
  kind: string;
  name: string;
  description: string;
  category: string;
  tags: readonly string[];
  /** The app's own pack (`builtin.*`). */
  builtin: boolean;
  /** A still of the item (a URL), when the catalogue has one. */
  thumbnail?: string;
  /** A short looping video of the item (a URL), fetched only when the item is hovered. */
  preview?: string;
  /**
   * Store items (S3.8): "available" in the store and not installed (a click installs it; no live
   * preview until then), "downloading", or "installed" from the store. Absent for the app's own.
   */
  download?: "available" | "downloading" | "installed";
  /** The store pack the item is in (store items). */
  pack?: string;
  /** Installed from a folder or a file the store did not review (S3.8). */
  unreviewed?: boolean;
}

/** What adding an item needs, known from the index before its pack is here. */
export interface ItemInfo {
  pack: string;
  item: string;
  version: string;
  /** The pack's content hash (what a project pins). */
  hash: string;
  name: string;
}

export type ItemLoad = { ok: true; item: EffectItemData } | { ok: false; message: string };

export class EffectLibrary {
  /** Installed items whose pack is here, by `pack/item@version`. */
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

  constructor(private readonly catalogue: Catalogue = appCatalogue) {
    this.ready = this.start();
    // A catalogue pack that arrives (hovered, used by the project): its effects install.
    catalogue.onPack(async (files, pack) => {
      await this.install(files, { keep: false, builtin: pack.builtin });
      this.recompute();
    });
  }

  private async start(): Promise<void> {
    await this.catalogue.ready;
    this.cache = this.catalogue.cache;
    // Packs installed in this browser that the catalogue does not list (added by hand, later the
    // store), every version; copies that fail their hash are left out. Catalogue packs load when
    // used, from the cache when it has them.
    if (this.cache) {
      const pins = await verifiedPins(this.cache).catch(() => []);
      for (const pin of pins) {
        if (this.files.has(pinKey(pin)) || this.catalogue.lists(pin)) continue;
        const files = await this.cache.read(pin).catch(() => null);
        if (files) await this.install(files, { keep: false });
      }
    }
    this.recompute();
  }

  /**
   * Installs a pack: validated, kept in the cache (unless it came from there or the catalogue,
   * which keeps its own), its effect items added. Returns the problems when it is not valid.
   * Filters and transitions are other item types; a pack with no effects adds nothing.
   */
  private async install(
    files: PackFiles,
    { keep = true, builtin = false }: { keep?: boolean; builtin?: boolean } = {},
  ): Promise<string[]> {
    // The LUTs tab lists the pack's filter items, if it has any.
    await filterLibrary.install(files, { builtin });
    // Presets and stickers (S3.10) are listed by the item library.
    await itemLibrary.install(files, { builtin });
    const loaded = await loadEffectPack(files, { builtin });
    if (!loaded.ok) return loaded.problems;
    // A pack with no effects (text animations, stickers, presets) is kept too, so a project that
    // pins one of its items finds it here and copies it into its folder.
    const first =
      loaded.items[0] ??
      (await loadPackFromFiles(files, builtin ? { allowBuiltin: true } : {}).then((p) =>
        p.ok ? { pack: p.pack.manifest.id, version: p.pack.manifest.version } : null,
      ));
    if (!first) return [];
    const pin = { id: first.pack, version: first.version, hash: await hashOf(files) };
    if (this.files.has(pinKey(pin))) return []; // this very copy is already here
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

  /**
   * Uninstalls a pack copy (S3.8): out of this browser's cache and the library. The open project
   * keeps running the copy it resolved (from its own folder), so nothing it uses breaks.
   */
  async remove(pin: PackPin): Promise<void> {
    await this.ready;
    this.files.delete(pinKey(pin));
    for (const [key, item] of this.installed)
      if (item.pack === pin.id && item.version === pin.version && item.hash === pin.hash)
        this.installed.delete(key);
    await this.cache?.remove?.(pin);
    this.recompute();
  }

  /** Installed items whose pack is here (loaded). */
  all(): EffectItemData[] {
    return [...this.installed.values()];
  }

  /**
   * What the library panel and the add menu list: every effect (or, for the Generators tab, every
   * generator) of the catalogue (loaded or not) and every other installed one, the app's own first.
   */
  entries(kind: "effect" | "generator" = "effect"): LibraryEntry[] {
    const out = new Map<string, LibraryEntry>();
    for (const item of this.catalogue.items()) {
      if (item.kind !== kind) continue;
      out.set(item.key, {
        key: item.key,
        kind,
        name: item.name,
        description: item.description ?? "",
        category: item.category ?? "other",
        tags: item.tags ?? [],
        builtin: item.pack.startsWith("builtin."),
        ...(item.thumbnail ? { thumbnail: this.catalogue.url(item.thumbnail) } : {}),
        ...(item.preview ? { preview: this.catalogue.url(item.preview) } : {}),
      });
    }
    for (const data of this.all()) {
      const key = effectDataKey(data);
      if (out.has(key) || (data.kind ?? "effect") !== kind) continue;
      out.set(key, {
        key,
        kind,
        name: data.item.name,
        description: data.item.description ?? "",
        category: data.item.category ?? "other",
        tags: data.item.tags ?? [],
        builtin: data.pack.startsWith("builtin."),
      });
    }
    return [...out.values()].sort((a, b) => Number(b.builtin) - Number(a.builtin));
  }

  /** What adding an item needs: from its loaded data, else from the index. */
  info(key: string): ItemInfo | undefined {
    const data = this.effective.get(key) ?? this.installed.get(key);
    if (data)
      return {
        pack: data.pack,
        item: data.item.id,
        version: data.version,
        hash: data.hash,
        name: data.item.name,
      };
    const item = this.catalogue.item(key);
    const pack = item && this.catalogue.pack(item.pack, item.version);
    if (!item || !pack || (item.kind !== "effect" && item.kind !== "generator")) return undefined;
    return {
      pack: item.pack,
      item: item.item,
      version: item.version,
      hash: pack.hash,
      name: item.name,
    };
  }

  /** Makes sure an item's pack is here (fetched once if needed): the item, or why it is not. */
  async load(key: string): Promise<ItemLoad> {
    await this.ready;
    const known = this.effective.get(key);
    if (known) return { ok: true, item: known };
    const entry = this.catalogue.item(key);
    if (!entry) return { ok: false, message: "That effect is not in the library." };
    const loaded = await this.catalogue.load(entry.pack, entry.version);
    if (!loaded.ok)
      return {
        ok: false,
        message: `${entry.name} could not be loaded: ${loaded.reasons.join("; ")}.`,
      };
    await this.install(loaded.files, { keep: false, builtin: loaded.pack.builtin });
    this.recompute();
    const item = this.effective.get(key);
    return item ? { ok: true, item } : { ok: false, message: `${entry.name} cannot run here.` };
  }

  /**
   * Makes sure a catalogue pack is here (its effects, and through the catalogue its transitions):
   * null when it is, else the reasons it is not.
   */
  async loadPack(id: string, version: string): Promise<string[] | null> {
    const loading = this.catalogue.load(id, version); // asked at once: `catalogue.idle` waits for it
    await this.ready;
    const loaded = await loading;
    if (!loaded.ok) return loaded.reasons;
    await this.install(loaded.files, { keep: false, builtin: loaded.pack.builtin });
    this.recompute();
    return null;
  }

  /** The item effects named `key` run with in the open project; none when it is missing. */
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

  /** The app's own packs as a shelf (a project pinning an example pack finds it there). */
  get appShelf(): PackShelf {
    return this.catalogue.shelf;
  }

  /** Keeps a copy fetched from the app in the pack cache. */
  keep(pin: PackPin, files: PackFiles): Promise<void> {
    return this.catalogue.keep(pin, files);
  }

  /** The open project's pins and the items resolved for them (ProjectPacks). */
  setProject(pins: readonly PackPin[], pinned: ReadonlyMap<string, EffectItemData>): void {
    this.pins = pins;
    this.pinned = new Map(pinned);
    this.recompute();
  }

  /** The items the project's effects and generators name, by key (what an export needs). */
  used(project: Project): Record<string, EffectItemData> {
    const out: Record<string, EffectItemData> = {};
    for (const sequence of project.sequences)
      for (const track of sequence.tracks)
        for (const clip of track.clips)
          for (const c of clip.components as { type: string }[]) {
            if (!(ITEM_COMPONENTS as readonly string[]).includes(c.type)) continue;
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
