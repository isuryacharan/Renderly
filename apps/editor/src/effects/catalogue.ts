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

/** The last index read, for when the server cannot be reached. */
export interface KeptIndex {
  read(url: string): Promise<unknown>;
  write(url: string, json: unknown): Promise<void>;
}

const INDEX_CACHE = "renderly-pack-index";

/** The index kept in Cache Storage (by URL), so the library works offline without a worker. */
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

/** Where the catalogue lives, relative to the page. */
const base = () => new URL("packs/", new URL(import.meta.env.BASE_URL, location.href));

export class Catalogue {
  private index: PackCatalogue | null = null;
  private readonly loads = new Map<string, Promise<PackLoad>>();
  private readonly listeners = new Set<
    (files: PackFiles, pack: CataloguePack) => void | Promise<void>
  >();
  /** This browser's pack cache, or null without a private file system (then: this session only). */
  cache: PackShelf | null = null;
  /** Why the index could not be read, when it could not. */
  problem: string | null = null;
  readonly ready: Promise<void>;

  private readonly root: () => URL;
  private readonly fetch: typeof fetch;
  private readonly kept: KeptIndex;

  constructor(
    options: {
      /** The folder the index is in (tests). */
      root?: () => URL;
      /** The pack cache (tests); this browser's OPFS cache by default. */
      cache?: () => Promise<PackShelf>;
      fetch?: typeof fetch;
      /** Where the last index read is kept (tests); Cache Storage by default. */
      kept?: KeptIndex;
    } = {},
  ) {
    this.root = options.root ?? base;
    this.fetch = options.fetch ?? ((...args) => fetch(...args));
    this.kept = options.kept ?? cacheStorageIndex;
    this.ready = this.start(options.cache ?? browserPackCache);
  }

  private async start(cache: () => Promise<PackShelf>): Promise<void> {
    try {
      this.cache = await cache();
    } catch {
      this.cache = null;
    }
    let url = "";
    try {
      url = new URL("index.json", this.root()).href;
      const response = await this.fetch(url);
      if (!response.ok) throw new Error(`the server answered ${response.status}`);
      const json: unknown = await response.json();
      this.index = parseCatalogue(json);
      if (!this.index) throw new Error("it is not a pack index");
      await this.kept.write(url, json).catch(() => undefined);
    } catch (error) {
      // Offline (or the server is down): the index last read, so packs already used still load
      // from the pack cache. Without one, nothing is offered.
      this.index = parseCatalogue(await this.kept.read(url).catch(() => null));
      if (!this.index) {
        this.problem = `The pack index could not be read: ${error instanceof Error ? error.message : String(error)}`;
        console.warn(this.problem);
      }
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
      const job = this.fetchPack(id, version);
      running = job;
      this.loads.set(key, job);
      this.track(job);
      // A failure is not remembered: asking again tries again (the network may be back).
      void job.then((result) => {
        if (!result.ok) this.loads.delete(key);
      });
    }
    return running;
  }

  private readonly inFlight = new Set<Promise<unknown>>();

  /** Counts `job` as pack work `idle` waits for (loads here, the project's pack resolution). */
  track(job: Promise<unknown>): void {
    this.inFlight.add(job);
    void job.finally(() => this.inFlight.delete(job)).catch(() => undefined);
  }

  /**
   * Resolves when no pack is being loaded or resolved (and every library has taken the ones that
   * came): what the engine link waits for before it says it has everything (tests).
   */
  async idle(): Promise<void> {
    await this.ready;
    while (this.inFlight.size > 0) await Promise.allSettled([...this.inFlight]);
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
    // The libraries install it before anyone waiting for the pack goes on.
    await Promise.allSettled([...this.listeners].map((listener) => listener(found.files, pack)));
    return { ok: true, files: found.files, pack, from: found.from };
  }

  /** Keeps a copy in the pack cache (checked against its pin first); a failure only costs a fetch. */
  async keep(pin: PackPin, files: PackFiles): Promise<void> {
    if (!this.cache) return;
    await savePack(this.cache, pin, files).catch((error: unknown) =>
      console.warn(`Could not keep ${pinKey(pin)} in the pack cache`, error),
    );
  }

  /** Hears of every pack as it loads (a load finishes once its listeners' promises do). */
  onPack(listener: (files: PackFiles, pack: CataloguePack) => void | Promise<void>): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

/** The app's one catalogue. */
export const catalogue = new Catalogue();
if (import.meta.env.DEV && typeof window !== "undefined") window.renderlyCatalogue = catalogue;
