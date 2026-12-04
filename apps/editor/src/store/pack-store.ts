// The in-app pack store (S3.8, spec §8.1): browse the store's index, install, update and
// uninstall packs, sideload one from a folder or a file, and say what the open project's packs ask
// to be credited with.
//
// - The index comes from the store's base URL (config.ts; none by default). Its bytes go through
//   `verifyIndex` (the registry's signature over its exact bytes, `index.json.sig`, checked
//   against the public keys in config.ts; S3.7) before they are read. An index refused there is
//   not used at all, and the store says why. The last index that passed is kept in Cache Storage
//   (`renderly-store-index`), so offline the store still lists packs and says it is showing what
//   it saw last.
// - Installing fetches the version's archive and keeps it only if its files hash to the index's
//   hash (`resolvePack`); it goes into this browser's pack cache (OPFS `pack-cache/`, S3.5), the
//   same cache the library and every project read. Installing a version never changes a clip.
// - Updating installs the newer version and removes older ones from the cache: a project that
//   pins an older version has its own copy in its folder (S3.5 copies every pack a project uses).
// - Uninstalling removes every version of the pack from the cache and the library. The open
//   project keeps the copy it resolved, so it still renders; its folder still has the pack.
// - Sideloading validates a pack from a folder or a zip and installs it the same way. A pack is
//   "unreviewed" when neither the app's own index nor the store's lists that exact copy
//   (id, version and content hash): sideloaded packs, and anything else installed by hand.

import {
  catalogueItemKey,
  compareVersions,
  parseVersion,
  creditFromIndex,
  creditFromManifest,
  directorySource,
  fileMapSource,
  indexLists,
  indexPack,
  needsCredit,
  pinKey,
  parseStoreIndex,
  readStoreIndex,
  resolvePack,
  savePack,
  STORE_INDEX,
  STORE_SIGNATURE,
  storePacks,
  storeShelf,
  updateFor,
  validatePack,
  verifiedPins,
  zipSource,
  hashOf,
  type CatalogueItem,
  type CataloguePack,
  type Credit,
  type DirectoryHandleLike,
  type ItemType,
  type PackCatalogue,
  type PackFiles,
  type PackPin,
  type PackShelf,
  type PackSource,
  type StorePack,
} from "@renderly/packs";
import type { KeptIndex } from "../effects/catalogue";
import type { LibraryEntry } from "../effects/library";

/** A pack installed in this browser that is not one of the app's own. */
export interface InstalledPack {
  pin: PackPin;
  name: string;
  kinds: ItemType[];
  /** Item keys (`pack/item@version`). */
  items: string[];
  credit: Credit;
  /** Not a copy the app or the store lists (sideloaded, or added by hand). */
  unreviewed: boolean;
}

export type PackState =
  | { state: "available" }
  | { state: "downloading" }
  | { state: "installed"; version: string; update?: CataloguePack }
  | { state: "included" };

/** What installing and uninstalling hand to the libraries (effects, transitions, LUTs). */
export interface PackInstaller {
  /** Adds a pack's items to the libraries (its files are already in the cache). */
  add(files: PackFiles): Promise<void>;
  /** Takes a pack copy's items out of the libraries. */
  remove(pin: PackPin): Promise<void>;
}

const INDEX_CACHE = "renderly-store-index";

const cacheStorageIndex: KeptIndex = {
  async read(url) {
    if (typeof caches === "undefined") return null;
    const kept = await (await caches.open(INDEX_CACHE)).match(url);
    return kept ? kept.json() : null;
  },
  async write(url, json) {
    if (typeof caches === "undefined") return;
    await (await caches.open(INDEX_CACHE)).put(url, new Response(JSON.stringify(json)));
  },
};

/** Every file of a pack source, by path (packs are small: a few hundred KB at most). */
export async function filesOf(source: PackSource): Promise<PackFiles> {
  const out: Record<string, Uint8Array> = {};
  for (const path of (await source.files()).keys()) out[path] = await source.read(path);
  return out;
}

export type SideloadResult =
  { ok: true; pin: PackPin; name: string } | { ok: false; problems: string[] };

export interface PackStoreOptions {
  /** The store's base URL (ending in "/"), or null when there is none. */
  base: string | null;
  /** The registry's public keys (Ed25519, base64): with any, the index must be signed by one. */
  keys?: readonly string[];
  fetch?: typeof fetch;
  kept?: KeptIndex;
  /** This browser's pack cache (null without a private file system). */
  cache: () => Promise<PackShelf | null>;
  /** Whether the app's own index lists a copy (those are the app's, not the store's). */
  app: { ready: Promise<unknown>; lists(pin: PackPin): boolean };
  installer: PackInstaller;
}

export class PackStore {
  /** The index as last read (from the store, else the copy kept from the last visit). */
  index: PackCatalogue | null = null;
  /** The index shown is the kept copy: the store could not be reached. */
  offline = false;
  /** Why the index could not be read at all, when it could not. */
  problem: string | null = null;
  readonly ready: Promise<void>;
  readonly configured: boolean;
  /** The store as a pack shelf, for projects whose pinned packs are missing elsewhere. */
  readonly shelf: PackShelf;

  private cache: PackShelf | null = null;
  private readonly installed = new Map<string, InstalledPack>();
  private readonly downloading = new Set<string>();
  private readonly listeners = new Set<() => void>();
  private version = 0;
  private readonly fetch: typeof fetch;
  private readonly kept: KeptIndex;

  constructor(private readonly options: PackStoreOptions) {
    this.configured = options.base !== null;
    this.fetch = options.fetch ?? ((...args) => fetch(...args));
    this.kept = options.kept ?? cacheStorageIndex;
    this.shelf = storeShelf({
      index: async () => {
        await this.ready;
        return this.index;
      },
      url: (path) => this.url(path),
      fetch: this.fetch,
      ...(this.configured ? {} : { unavailable: "the pack store is not available yet" }),
    });
    this.ready = this.start();
  }

  private async start(): Promise<void> {
    this.cache = await this.options.cache().catch(() => null);
    await Promise.all([this.refresh(), this.scanInstalled()]);
  }

  /** A path in the store (an archive, a still, a preview) as a URL. */
  url(path: string): string {
    return new URL(path, this.options.base ?? "http://invalid/").href;
  }

  /** Reads the index again (the store's, else the kept copy). */
  async refresh(): Promise<void> {
    if (!this.options.base) {
      this.index = null;
      this.problem = null;
      this.changed();
      return;
    }
    const url = this.url(STORE_INDEX);
    const keys = this.options.keys ?? [];
    try {
      const response = await this.fetch(url, { cache: "no-cache" });
      if (!response.ok) throw new Error(`the store answered ${response.status}`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      // The detached signature next to the index (only asked for when a key is configured).
      let signature: Uint8Array | null = null;
      if (keys.length > 0) {
        const signed = await this.fetch(this.url(STORE_SIGNATURE), { cache: "no-cache" });
        if (signed.ok) signature = new Uint8Array(await signed.arrayBuffer());
      }
      const read = await readStoreIndex(bytes, signature, keys);
      if (!read.ok) {
        // Refused (not signed, signed by another key, changed after signing, not an index):
        // never used, and the kept copy is not shown in its place as if only the network failed.
        this.index = null;
        this.offline = false;
        this.problem = `its index was refused: ${read.reason}`;
        this.changed();
        return;
      }
      this.index = read.index;
      this.offline = false;
      this.problem = null;
      await this.kept.write(url, read.index).catch(() => undefined);
    } catch (error) {
      const kept = await this.kept.read(url).catch(() => null);
      const read = kept ? parseStoreIndex(new TextEncoder().encode(JSON.stringify(kept))) : null;
      if (read?.ok) {
        this.index = read.index;
        this.offline = true;
        this.problem = null;
      } else {
        this.problem = error instanceof Error ? error.message : String(error);
      }
    }
    for (const installed of this.installed.values())
      installed.unreviewed = !this.reviewed(installed.pin);
    this.changed();
  }

  /** The packs in this browser's cache that are not the app's own. */
  private async scanInstalled(): Promise<void> {
    if (!this.cache) return;
    await this.options.app.ready;
    for (const pin of await verifiedPins(this.cache).catch(() => [])) {
      if (this.options.app.lists(pin)) continue;
      const files = await this.cache.read(pin).catch(() => null);
      if (!files) continue;
      // The libraries list it too (its transitions are not loaded from the cache otherwise).
      await this.options.installer.add(files);
      await this.record(pin, files);
    }
    this.changed();
  }

  /** Notes an installed copy (its name, items and credit), or nothing when it does not validate. */
  private async record(pin: PackPin, files: PackFiles): Promise<InstalledPack | null> {
    const result = await validatePack(fileMapSource(files));
    if (!result.ok) return null;
    const { manifest, items } = result.pack;
    const entry: InstalledPack = {
      pin,
      name: manifest.name,
      kinds: [...new Set(items.map((i) => i.type))],
      items: items.map((i) => catalogueItemKey(manifest.id, i.def.id, manifest.version)),
      credit: creditFromManifest(manifest, items),
      unreviewed: !this.reviewed(pin),
    };
    this.installed.set(pinKey(pin), entry);
    return entry;
  }

  /** Whether the app's index or the store's lists this exact copy. */
  reviewed(pin: PackPin): boolean {
    return this.options.app.lists(pin) || indexLists(this.index, pin);
  }

  /** The store's packs, each with its versions (none without an index). */
  packs(): StorePack[] {
    return this.index ? storePacks(this.index) : [];
  }

  pack(id: string): StorePack | undefined {
    return this.packs().find((p) => p.id === id);
  }

  /** Installed packs that are not the app's own, by name. */
  installedPacks(): InstalledPack[] {
    const version = (p: InstalledPack) => parseVersion(p.pin.version) ?? ([0, 0, 0] as const);
    return [...this.installed.values()].sort(
      (a, b) =>
        a.name.localeCompare(b.name) ||
        a.pin.id.localeCompare(b.pin.id) ||
        compareVersions(version(a), version(b)),
    );
  }

  /** Installed copies of a pack, any version. */
  installedVersions(id: string): InstalledPack[] {
    return this.installedPacks().filter((p) => p.pin.id === id);
  }

  /** Where a store pack stands in this browser. */
  state(id: string): PackState {
    if (this.downloading.has(id)) return { state: "downloading" };
    const pack = this.pack(id);
    if (pack && this.options.app.lists(pack.latest)) return { state: "included" };
    const here = this.installedVersions(id);
    const newest = here.at(-1);
    if (!newest) return { state: "available" };
    const update = this.index ? updateFor(this.index, newest.pin) : undefined;
    return { state: "installed", version: newest.pin.version, ...(update ? { update } : {}) };
  }

  /**
   * Installs a version (the offered one by default): fetched, checked against the index's hash,
   * kept in the cache, added to the libraries. Older versions are removed from the cache (projects
   * keep their own copies). Returns why not, or null.
   */
  async install(id: string, version?: string): Promise<string | null> {
    await this.ready;
    const pack = version ? indexPack(this.index, id, version) : this.pack(id)?.latest;
    if (!pack) return `${id} is not in the store.`;
    if (pack.yanked) return `${pack.name} ${pack.version} was withdrawn from the store.`;
    if (this.downloading.has(id)) return null;
    this.downloading.add(id);
    this.changed();
    try {
      const pin = { id: pack.id, version: pack.version, hash: pack.hash };
      const found = await resolvePack(pin, [this.shelf]);
      if (!found.ok) return `${pack.name} could not be installed: ${found.reasons.join("; ")}.`;
      const problem = await this.keep(pin, found.files);
      if (problem) return problem;
      for (const old of this.installedVersions(id))
        if (pinKey(old.pin) !== pinKey(pin)) await this.drop(old.pin);
      return null;
    } finally {
      this.downloading.delete(id);
      this.changed();
    }
  }

  /** Installs the newest version of an installed pack. */
  update(id: string): Promise<string | null> {
    const state = this.state(id);
    if (state.state !== "installed" || !state.update)
      return Promise.resolve(`There is no update for ${id}.`);
    return this.install(id, state.update.version);
  }

  /** Removes every installed version of a pack from this browser (projects keep their copies). */
  async uninstall(id: string): Promise<string | null> {
    await this.ready;
    const versions = this.installedVersions(id);
    if (versions.length === 0) return `${id} is not installed.`;
    for (const v of versions) await this.drop(v.pin);
    this.changed();
    return null;
  }

  /** Installs a pack from a folder the person picked (unreviewed unless the store lists it). */
  async sideloadFolder(handle: DirectoryHandleLike): Promise<SideloadResult> {
    return this.sideload(await filesOf(await directorySource(handle)));
  }

  /** Installs a pack from a zip archive (unreviewed unless the store lists it). */
  async sideloadArchive(bytes: Uint8Array): Promise<SideloadResult> {
    let files: PackFiles;
    try {
      files = await filesOf(await zipSource(bytes));
    } catch (error) {
      return { ok: false, problems: [error instanceof Error ? error.message : String(error)] };
    }
    return this.sideload(files);
  }

  /** Validates and installs a pack's files. */
  async sideload(files: PackFiles): Promise<SideloadResult> {
    await this.ready;
    const result = await validatePack(fileMapSource(files));
    if (!result.ok)
      return {
        ok: false,
        problems: result.issues
          .filter((i) => i.severity === "error")
          .map((i) => `${i.file}${i.path ? ` ${i.path}` : ""}: ${i.message}`),
      };
    const { manifest } = result.pack;
    const pin = { id: manifest.id, version: manifest.version, hash: await hashOf(files) };
    if (this.options.app.lists(pin)) return { ok: true, pin, name: manifest.name };
    const problem = await this.keep(pin, files);
    return problem ? { ok: false, problems: [problem] } : { ok: true, pin, name: manifest.name };
  }

  /** Keeps a copy in the cache and adds it to the libraries; why not, or null. */
  private async keep(pin: PackPin, files: PackFiles): Promise<string | null> {
    if (this.cache) {
      const kept = await this.cache.read(pin).catch(() => null);
      if (!kept)
        try {
          await savePack(this.cache, pin, files);
        } catch (error) {
          return `${pin.id} ${pin.version} could not be kept in this browser: ${error instanceof Error ? error.message : String(error)}`;
        }
    }
    await this.options.installer.add(files);
    await this.record(pin, files);
    this.changed();
    return null;
  }

  private async drop(pin: PackPin): Promise<void> {
    await this.options.installer.remove(pin);
    await this.cache?.remove?.(pin).catch(() => undefined);
    this.installed.delete(pinKey(pin));
  }

  /**
   * The credits the given packs ask for (CC-BY-4.0 or a credit line), from their files when they
   * are installed, else from an index that lists them. `known` adds credits of packs this store
   * has no record of (the open project's own copies).
   */
  credits(pins: readonly PackPin[], known: readonly Credit[] = []): Credit[] {
    const out = new Map<string, Credit>();
    for (const credit of known) out.set(`${credit.pack}@${credit.version}`, credit);
    for (const pin of pins) {
      const key = `${pin.id}@${pin.version}`;
      if (out.has(key)) continue;
      const installed = this.installed.get(pinKey(pin));
      const listed = this.index && indexPack(this.index, pin.id, pin.version);
      const credit =
        installed?.credit ?? (listed && this.index ? creditFromIndex(this.index, listed) : null);
      if (credit) out.set(key, credit);
    }
    return [...out.values()].filter(needsCredit);
  }

  /** Every installed pack's credit that needs one. */
  installedCredits(): Credit[] {
    return this.installedPacks()
      .map((p) => p.credit)
      .filter(needsCredit);
  }

  /**
   * The store's items of a kind for the library: items of packs not installed (download state
   * "available" or "downloading"); installed ones are listed by the libraries themselves.
   */
  libraryEntries(kind: ItemType): LibraryEntry[] {
    const out: LibraryEntry[] = [];
    for (const pack of this.packs()) {
      const state = this.state(pack.id);
      if (state.state === "installed" || state.state === "included") continue;
      if (pack.latest.yanked) continue;
      for (const item of pack.items) {
        if (item.kind !== kind) continue;
        out.push(this.entry(item, state.state === "downloading" ? "downloading" : "available"));
      }
    }
    return out;
  }

  private entry(item: CatalogueItem, download: "available" | "downloading"): LibraryEntry {
    return {
      key: item.key,
      kind: item.kind,
      name: item.name,
      description: item.description ?? "",
      category: item.category ?? "other",
      tags: item.tags ?? [],
      builtin: false,
      download,
      pack: item.pack,
      ...(item.thumbnail ? { thumbnail: this.url(item.thumbnail) } : {}),
      ...(item.preview ? { preview: this.url(item.preview) } : {}),
    };
  }

  /** The installed pack an item key belongs to, if any. */
  installedItem(key: string): InstalledPack | undefined {
    for (const p of this.installed.values()) if (p.items.includes(key)) return p;
    return undefined;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  get revision(): number {
    return this.version;
  }

  private changed(): void {
    this.version++;
    for (const listener of this.listeners) listener();
  }
}
