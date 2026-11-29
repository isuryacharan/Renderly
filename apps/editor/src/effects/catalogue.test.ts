// The app's pack catalogue: the index alone at start, each pack fetched once and kept in the
// cache, copies that do not hash to the index refused (from the cache and from the server).

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildCatalogue,
  hashOf,
  memoryShelf,
  pinKey,
  writeZip,
  type CatalogueBuild,
  type PackFiles,
} from "@renderly/packs";
import { Catalogue, type KeptIndex } from "./catalogue";
import { EffectLibrary } from "./library";
import { TransitionLibrary } from "./transitions";

const REPO = join(__dirname, "../../../..");

function folder(root: string): Record<string, Uint8Array> {
  const out: Record<string, Uint8Array> = {};
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else out[relative(root, path).replace(/\\/g, "/")] = new Uint8Array(readFileSync(path));
    }
  };
  walk(root);
  return out;
}

let built: Promise<CatalogueBuild> | null = null;
const build = () =>
  (built ??= buildCatalogue(
    [
      { files: folder(join(REPO, "packs/builtin/effects")), builtin: true },
      { files: folder(join(REPO, "packs/builtin/transitions")), builtin: true },
      { files: folder(join(REPO, "docs/packs/examples/retro-vhs")), builtin: false },
    ],
    (_pack, _version, item) => (item === "noir" ? { thumbnail: "previews/noir.webp" } : {}),
  ));

const ROOT = new URL("https://app.example/packs/");

/** A server for the catalogue, logging what is asked for; `tamper` changes an archive's bytes. */
async function server(options: { tamper?: boolean; offline?: () => boolean } = {}) {
  const { index, archives } = await build();
  const requests: string[] = [];
  const fetcher = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    const name = url.pathname.slice(ROOT.pathname.length);
    requests.push(name);
    if (options.offline?.()) throw new TypeError("Failed to fetch");
    if (name === "index.json") return new Response(JSON.stringify(index));
    let bytes = archives.get(name);
    if (!bytes) return new Response("", { status: 404 });
    if (options.tamper) {
      const { filesFromArchive } = await import("@renderly/packs");
      const files = { ...(await filesFromArchive(bytes)) };
      files["pack.json"] = new TextEncoder().encode(
        new TextDecoder().decode(files["pack.json"]).replace('"Retro VHS"', '"Retro VHS!"'),
      );
      bytes = await writeZip(files);
    }
    return new Response(bytes as Uint8Array<ArrayBuffer>);
  }) as typeof fetch;
  return { fetcher, requests, index };
}

/** Where a browser keeps the last index read (Cache Storage in the app). */
function memoryKept(): KeptIndex & { entries: Map<string, unknown> } {
  const entries = new Map<string, unknown>();
  return {
    entries,
    read: async (url) => entries.get(url) ?? null,
    write: async (url, json) => void entries.set(url, json),
  };
}

const catalogueWith = (
  fetcher: typeof fetch,
  cache = memoryShelf("cache"),
  kept = memoryKept(),
) => ({
  cache,
  kept,
  catalogue: new Catalogue({ root: () => ROOT, cache: async () => cache, fetch: fetcher, kept }),
});

describe("Catalogue", () => {
  it("reads only the index at start, and lists its items with their stills", async () => {
    const { fetcher, requests } = await server();
    const { catalogue } = catalogueWith(fetcher);
    await catalogue.ready;
    expect(requests).toEqual(["index.json"]);
    expect(catalogue.items().length).toBe(28);
    expect(catalogue.item("builtin.effects/noir@1.0.0")?.thumbnail).toBe("previews/noir.webp");
    expect(catalogue.url("previews/noir.webp")).toBe(
      "https://app.example/packs/previews/noir.webp",
    );
  });

  it("fetches a pack once, however many ask, keeps it in the cache and announces it once", async () => {
    const { fetcher, requests, index } = await server();
    const { catalogue, cache } = catalogueWith(fetcher);
    const heard: string[] = [];
    catalogue.onPack((_files, pack) => void heard.push(pack.id));
    const [a, b] = await Promise.all([
      catalogue.load("example.retro-vhs", "1.0.0"),
      catalogue.load("example.retro-vhs", "1.0.0"),
    ]);
    await catalogue.load("example.retro-vhs", "1.0.0");
    expect(a.ok && b.ok).toBe(true);
    expect(a.ok && a.from).toBe("app");
    expect(requests.filter((r) => r.endsWith(".zip"))).toEqual(["example.retro-vhs@1.0.0.zip"]);
    expect(heard).toEqual(["example.retro-vhs"]);
    const pack = index.packs.find((p) => p.id === "example.retro-vhs");
    if (!pack) throw new Error("no pack");
    expect(cache.entries.has(pinKey(pack))).toBe(true);
    expect(await hashOf((a.ok && a.files) as PackFiles)).toBe(pack.hash);
  });

  it("loads from the cache next session, with the network off", async () => {
    let offline = false;
    const { fetcher, requests } = await server({ offline: () => offline });
    const first = catalogueWith(fetcher);
    expect((await first.catalogue.load("builtin.effects", "1.0.0")).ok).toBe(true);
    // The next session, with the network off: the index last read, packs from the pack cache.
    offline = true;
    const next = catalogueWith(fetcher, first.cache, first.kept);
    await next.catalogue.ready;
    expect(next.catalogue.problem).toBeNull();
    expect(next.catalogue.items()).toHaveLength(28);
    const loaded = await next.catalogue.load("builtin.effects", "1.0.0");
    expect(loaded.ok && loaded.from).toBe("cache");
    expect(requests.filter((r) => r.endsWith(".zip"))).toEqual(["builtin.effects@1.0.0.zip"]);
    // A pack never fetched cannot load offline, and says why; asking again later tries again.
    const missing = await next.catalogue.load("example.retro-vhs", "1.0.0");
    expect(missing.ok).toBe(false);
    expect(!missing.ok && missing.reasons.join("; ")).toMatch(/could not be read/);
  });

  it("refuses a cached copy that does not hash to the index, and fetches the real one", async () => {
    const { fetcher, requests, index } = await server();
    const { catalogue, cache } = catalogueWith(fetcher);
    const pack = index.packs.find((p) => p.id === "example.retro-vhs");
    if (!pack) throw new Error("no pack");
    // A copy kept under the index's pin, but changed afterwards.
    const real = await (
      await import("@renderly/packs")
    ).filesFromArchive((await build()).archives.get(pack.archive) as Uint8Array);
    cache.entries.set(pinKey(pack), { ...real, "extra.txt": new Uint8Array([1]) });
    const loaded = await catalogue.load(pack.id, pack.version);
    expect(loaded.ok && loaded.from).toBe("app");
    expect(requests).toContain(pack.archive);
    // The cache now holds the right copy again.
    expect(await hashOf(cache.entries.get(pinKey(pack)) as PackFiles)).toBe(pack.hash);
  });

  it("refuses a fetched copy that does not hash to the index, keeping nothing", async () => {
    const { fetcher } = await server({ tamper: true });
    const { catalogue, cache } = catalogueWith(fetcher);
    const heard: string[] = [];
    catalogue.onPack((_files, pack) => void heard.push(pack.id));
    const loaded = await catalogue.load("example.retro-vhs", "1.0.0");
    expect(loaded.ok).toBe(false);
    expect(!loaded.ok && loaded.reasons.join("; ")).toMatch(/does not match its content hash/);
    expect(cache.entries.size).toBe(0);
    expect(heard).toEqual([]);
  });

  it("says why when the index cannot be read, and offers nothing", async () => {
    const fetcher = (async () => new Response("nope", { status: 500 })) as typeof fetch;
    const { catalogue } = catalogueWith(fetcher);
    await catalogue.ready;
    expect(catalogue.items()).toEqual([]);
    expect(catalogue.problem).toMatch(/500/);
    const loaded = await catalogue.load("builtin.effects", "1.0.0");
    expect(!loaded.ok && loaded.reasons[0]).toMatch(/pack index could not be read/);
  });
});

describe("the libraries before and after a pack arrives", () => {
  it("lists every effect from the index and adds one without its pack", async () => {
    const { fetcher, requests } = await server();
    const { catalogue } = catalogueWith(fetcher);
    const library = new EffectLibrary(catalogue);
    await library.ready;
    const entries = library.entries();
    expect(entries.map((e) => e.key)).toContain("example.retro-vhs/retro-vhs@1.0.0");
    expect(entries.filter((e) => e.builtin)).toHaveLength(15);
    expect(entries.find((e) => e.key === "builtin.effects/noir@1.0.0")?.thumbnail).toBe(
      "https://app.example/packs/previews/noir.webp",
    );
    const info = library.info("example.retro-vhs/retro-vhs@1.0.0");
    const { index } = await build();
    expect(info).toEqual({
      pack: "example.retro-vhs",
      item: "retro-vhs",
      version: "1.0.0",
      hash: index.packs.find((p) => p.id === "example.retro-vhs")?.hash,
      name: "Retro VHS",
    });
    expect(library.get("example.retro-vhs/retro-vhs@1.0.0")).toBeUndefined();
    expect(requests).toEqual(["index.json"]);
    // Loading it fetches its pack once; the loaded item has the index's hash.
    const loaded = await library.load("example.retro-vhs/retro-vhs@1.0.0");
    expect(loaded.ok && loaded.item.hash).toBe(info?.hash);
    await library.load("example.retro-vhs/retro-vhs@1.0.0");
    expect(requests.filter((r) => r.endsWith(".zip"))).toEqual(["example.retro-vhs@1.0.0.zip"]);
    expect(library.get("example.retro-vhs/retro-vhs@1.0.0")).toBeDefined();
  });

  it("adds a transition from the index, and loads it when its pack arrives", async () => {
    const { fetcher } = await server();
    const { catalogue } = catalogueWith(fetcher);
    const transitions = new TransitionLibrary(catalogue);
    await transitions.ready;
    const key = "builtin.transitions/crossfade@1.0.0";
    expect(transitions.entries()).toHaveLength(12);
    const before = transitions.info(key);
    expect(before).toMatchObject({ pack: "builtin.transitions", item: "crossfade", hash: "" });
    expect(before?.defaultDuration).toBeGreaterThan(0);
    expect(transitions.get(key)).toBeUndefined();
    expect(await transitions.load(key)).toBeDefined();
    expect(transitions.info(key)).toEqual(before);
    expect(transitions.all()).toHaveLength(12);
  });
});
