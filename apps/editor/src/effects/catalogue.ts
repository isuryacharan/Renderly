// The app's pack catalogue (owner's request of 2026-11-30): packs load on demand, so the page
// loads the same however many packs there are. The page fetches only the index (`packs/index.json`,
// written by packs/plugin.ts: names, categories, stills); a pack's files arrive, as one archive,
// when something first needs them (an item applied, hovered or used by the open project), and are
// kept in this browser's pack cache (OPFS `pack-cache/`, S3.5) from then on, offline too.
//
// Every copy goes through `resolvePack` with the index's content hash as its pin: the cache is
// tried first, then the app's own server; a copy whose files do not hash to the pin is refused
// (from either), so a changed or damaged copy is never run (AGENTS rule 7).

import {
  cataloguePin,
  filesFromArchive,
  parseCatalogue,
  pinKey,
  resolvePack,
  savePack,
  type CatalogueItem,
  type CataloguePack,
  type PackCatalogue,
  type PackFiles,
  type PackPin,
  type PackShelf,
} from "@renderly/packs";
import { browserPackCache } from "@renderly/storage";

declare global {
  interface Window {
    /** Dev builds only: the pack catalogue, for the end-to-end checks. */
    renderlyCatalogue?: Catalogue;
  }
}

export type PackLoad =
  | { ok: true; files: PackFiles; pack: CataloguePack; from: string }
  | { ok: false; reasons: string[] };

/** Where the catalogue lives, relative to the page. */
const base = () => new URL("packs/", new URL(import.meta.env.BASE_URL, location.href));

export class Catalogue {
  private index: PackCatalogue | null = null;
  private readonly loads = new Map<string, Promise<PackLoad>>();
  private readonly listeners = new Set<(files: PackFiles, pack: CataloguePack) => void>();
  /** This browser's pack cache, or null without a private file system (then: this session only). */
  cache: PackShelf | null = null;
  /** Why the index could not be read, when it could not. */
  problem: string | null = null;
  readonly ready: Promise<void>;

  private readonly root: () => URL;
  private readonly fetch: typeof fetch;

  constructor(
    options: {
      /** The folder the index is in (tests). */
      root?: () => URL;
      /** The pack cache (tests); this browser's OPFS cache by default. */
      cache?: () => Promise<PackShelf>;
      fetch?: typeof fetch;
    } = {},
  ) {
    this.root = options.root ?? base;
    this.fetch = options.fetch ?? ((...args) => fetch(...args));
    this.ready = this.start(options.cache ?? browserPackCache);
  }

  private async start(cache: () => Promise<PackShelf>): Promise<void> {
    try {
      this.cache = await cache();
    } catch {
      this.cache = null;
    }
    try {
      const response = await this.fetch(new URL("index.json", this.root()));
      if (!response.ok) throw new Error(`the server answered ${response.status}`);
      this.index = parseCatalogue(await response.json());
      if (!this.index) throw new Error("it is not a pack index");
    } catch (error) {
      this.problem = `The pack index could not be read: ${error instanceof Error ? error.message : String(error)}`;
      console.warn(this.problem);
    }
  }

  /** Every item the index lists. */
  items(): readonly CatalogueItem[] {
    return this.index?.items ?? [];
  }

  item(key: string): CatalogueItem | undefined {
    return this.index?.items.find((i) => i.key === key);
  }

  pack(id: string, version: string): CataloguePack | undefined {
    return this.index?.packs.find((p) => p.id === id && p.version === version);
  }

  /** Whether a pin is a pack the index lists (same contents). */
  lists(pin: PackPin): boolean {
    return this.pack(pin.id, pin.version)?.hash === pin.hash;
  }

  /** A file the index names (a still, a preview), as a URL. */
  url(path: string): string {
    return new URL(path, this.root()).href;
  }

  /** The app's server as a shelf: the archive of a pack the index lists with that very hash. */
  readonly shelf: PackShelf = {
    name: "app",
    read: async (pin) => {
      await this.ready;
      const pack = this.pack(pin.id, pin.version);
      if (!pack || pack.hash !== pin.hash) return null;
      const response = await this.fetch(this.url(pack.archive));
      if (!response.ok) throw new Error(`the server answered ${response.status}`);
      return filesFromArchive(new Uint8Array(await response.arrayBuffer()));
    },
  };

  /**
   * A pack's files: from the cache, else fetched (once, however many ask) and kept in the cache.
   * Listeners hear of each pack the first time it loads.
   */
  load(id: string, version: string): Promise<PackLoad> {
    const key = `${id}@${version}`;
    let running = this.loads.get(key);
    if (!running) {
      running = this.fetchPack(id, version);
      this.loads.set(key, running);
      // A failure is not remembered: asking again tries again (the network may be back).
      void running.then((result) => {
        if (!result.ok) this.loads.delete(key);
      });
    }
    return running;
  }

  private async fetchPack(id: string, version: string): Promise<PackLoad> {
    await this.ready;
    const pack = this.pack(id, version);
    if (!pack)
      return { ok: false, reasons: [this.problem ?? `${id} ${version} is not in the app's packs`] };
    const pin = cataloguePin(pack);
    const shelves = this.cache ? [this.cache, this.shelf] : [this.shelf];
    const found = await resolvePack(pin, shelves);
    if (!found.ok) return found;
    if (found.from !== "cache") await this.keep(pin, found.files);
    for (const listener of this.listeners) listener(found.files, pack);
    return { ok: true, files: found.files, pack, from: found.from };
  }

  /** Keeps a copy in the pack cache (checked against its pin first); a failure only costs a fetch. */
  async keep(pin: PackPin, files: PackFiles): Promise<void> {
    if (!this.cache) return;
    await savePack(this.cache, pin, files).catch((error: unknown) =>
      console.warn(`Could not keep ${pinKey(pin)} in the pack cache`, error),
    );
  }

  /** Hears of every pack as it loads. */
  onPack(listener: (files: PackFiles, pack: CataloguePack) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

/** The app's one catalogue. */
export const catalogue = new Catalogue();
if (import.meta.env.DEV && typeof window !== "undefined") window.renderlyCatalogue = catalogue;
