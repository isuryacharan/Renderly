// The in-app store (S3.8): index from the store (kept for offline), install checked against the
// index's hash, update replacing older versions, uninstall, sideloading marked unreviewed, the
// library's download states, and credits.

import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  buildCatalogue,
  generateSigningKeys,
  signIndex,
  memoryShelf,
  pinKey,
  writeZip,
  type CatalogueBuild,
  type PackFiles,
  type PackPin,
} from "@renderly/packs";
import { readFolder } from "../../../../packages/packs/src/test-fixtures";
import type { KeptIndex } from "../effects/catalogue";
import { PackStore } from "./pack-store";

const STORE = join(__dirname, "../../../store-site/test-store");
const V1 = () => readFolder(join(STORE, "credit-tint-1.0.0"));
const V11 = () => readFolder(join(STORE, "credit-tint-1.1.0"));
const BASE = "https://store.example/";

let built: Promise<CatalogueBuild> | null = null;
const build = () =>
  (built ??= buildCatalogue(
    [
      { files: V1(), builtin: false },
      { files: V11(), builtin: false },
    ],
    (_p, _v, item) => ({ thumbnail: `previews/${item}.webp` }),
    { fields: true },
  ));

async function setup(options: { offline?: () => boolean; tamper?: boolean } = {}) {
  const { index, archives } = await build();
  const requests: string[] = [];
  const fetcher = (async (input: RequestInfo | URL) => {
    const name = String(input).slice(BASE.length);
    requests.push(name);
    if (options.offline?.()) throw new TypeError("Failed to fetch");
    if (name === "index.json") return new Response(JSON.stringify(index));
    let bytes = archives.get(name);
    if (bytes && options.tamper) bytes = await writeZip({ "pack.json": new Uint8Array([1]) });
    return bytes
      ? new Response(bytes as Uint8Array<ArrayBuffer>)
      : new Response("", { status: 404 });
  }) as typeof fetch;
  const kept = new Map<string, unknown>();
  const keptIndex: KeptIndex = {
    read: async (url) => kept.get(url) ?? null,
    write: async (url, json) => void kept.set(url, json),
  };
  const cache = memoryShelf("cache");
  const added: string[] = [];
  const removed: string[] = [];
  const make = () =>
    new PackStore({
      base: BASE,
      fetch: fetcher,
      kept: keptIndex,
      cache: async () => cache,
      app: { ready: Promise.resolve(), lists: () => false },
      installer: {
        add: async (files: PackFiles) => void added.push(Object.keys(files).length.toString()),
        remove: async (pin: PackPin) => void removed.push(pinKey(pin)),
      },
    });
  return { index, cache, requests, added, removed, make };
}

describe("PackStore", () => {
  it("lists the store's packs, offers the newest, and installs it checked and kept", async () => {
    const { cache, make, added } = await setup();
    const store = make();
    await store.ready;
    expect(store.packs().map((p) => p.id)).toEqual(["test.credits"]);
    expect(store.state("test.credits")).toEqual({ state: "available" });
    // The library lists the store's item as available, with its still from the store.
    const [entry] = store.libraryEntries("effect");
    expect(entry).toMatchObject({
      key: "test.credits/warm@1.1.0",
      download: "available",
      thumbnail: `${BASE}previews/warm.webp`,
    });
    expect(await store.install("test.credits")).toBeNull();
    expect(store.state("test.credits")).toEqual({ state: "installed", version: "1.1.0" });
    expect([...cache.entries.keys()]).toHaveLength(1);
    expect(added).toHaveLength(1);
    expect(store.libraryEntries("effect")).toEqual([]);
    expect(store.installedPacks()[0]?.unreviewed).toBe(false);
  });

  it("refuses an archive that does not hash to the index, keeping nothing", async () => {
    const { cache, make } = await setup({ tamper: true });
    const store = make();
    const problem = await store.install("test.credits");
    expect(problem).toMatch(/does not match its content hash/);
    expect(cache.entries.size).toBe(0);
    expect(store.state("test.credits")).toEqual({ state: "available" });
  });

  it("offers an update, and updating removes the older version from this browser", async () => {
    const { index, cache, make, removed } = await setup();
    const store = make();
    expect(await store.install("test.credits", "1.0.0")).toBeNull();
    const state = store.state("test.credits");
    expect(state.state === "installed" && state.update?.version).toBe("1.1.0");
    expect(await store.update("test.credits")).toBeNull();
    expect(store.state("test.credits")).toEqual({ state: "installed", version: "1.1.0" });
    const old = index.packs.find((p) => p.version === "1.0.0");
    expect(removed).toEqual([`test.credits@1.0.0#${old?.hash}`]);
    expect(cache.entries.size).toBe(1);
  });

  it("uninstalls every version", async () => {
    const { cache, make } = await setup();
    const store = make();
    await store.install("test.credits");
    expect(await store.uninstall("test.credits")).toBeNull();
    expect(cache.entries.size).toBe(0);
    expect(store.state("test.credits")).toEqual({ state: "available" });
  });

  it("finds packs installed in an earlier visit in the cache", async () => {
    const { make } = await setup();
    const first = make();
    await first.install("test.credits");
    const again = make();
    await again.ready;
    expect(again.installedPacks().map((p) => pinKey(p.pin).split("#")[0])).toEqual([
      "test.credits@1.1.0",
    ]);
  });

  it("works from the index it kept when the store cannot be reached", async () => {
    let offline = false;
    const { make } = await setup({ offline: () => offline });
    const online = make();
    await online.install("test.credits", "1.0.0");
    offline = true;
    const store = make();
    await store.ready;
    expect(store.offline).toBe(true);
    expect(store.packs().map((p) => p.id)).toEqual(["test.credits"]);
    expect(store.installedPacks()).toHaveLength(1);
    // Installing needs the network: it says so, and the installed version stays.
    expect(await store.install("test.credits")).toMatch(/could not be installed/);
    expect(store.state("test.credits")).toMatchObject({ state: "installed", version: "1.0.0" });
  });

  it("without a store, says it is not available and asks the network nothing", async () => {
    const { requests } = await setup();
    const store = new PackStore({
      base: null,
      cache: async () => memoryShelf("cache"),
      app: { ready: Promise.resolve(), lists: () => false },
      installer: { add: async () => undefined, remove: async () => undefined },
    });
    await store.ready;
    expect(store.configured).toBe(false);
    expect(store.packs()).toEqual([]);
    expect(store.shelf.unavailable).toBe("the pack store is not available yet");
    expect(requests).toEqual([]);
  });

  it("sideloads a pack, unreviewed unless the store lists that very copy", async () => {
    const { make } = await setup();
    const store = make();
    const changed = {
      ...V1(),
      "effects/warm/warm.frag": new TextEncoder().encode("void main(){}"),
    };
    const own = await store.sideload(changed);
    expect(own.ok).toBe(true);
    expect(store.installedPacks().find((p) => p.pin.version === "1.0.0")?.unreviewed).toBe(true);
    // The same files as the store's 1.1.0, from a zip: reviewed.
    const zipped = await store.sideloadArchive(await writeZip(V11()));
    expect(zipped.ok).toBe(true);
    expect(store.installedPacks().find((p) => p.pin.version === "1.1.0")?.unreviewed).toBe(false);
    // Not a pack: refused, with the reasons.
    const bad = await store.sideload({ "pack.json": new TextEncoder().encode("{}") });
    expect(bad.ok).toBe(false);
    expect(bad.ok ? [] : bad.problems.length).toBeGreaterThan(0);
  });

  it("lists credits for CC-BY packs, from installed files or the index", async () => {
    const { index, make } = await setup();
    const store = make();
    await store.ready;
    const pin = (version: string) => {
      const p = index.packs.find((x) => x.version === version);
      if (!p) throw new Error(version);
      return { id: p.id, version: p.version, hash: p.hash };
    };
    // Not installed: from the index.
    expect(store.credits([pin("1.0.0")]).map((c) => c.attribution)).toEqual([
      "Credit Tint by Store Test Author, CC BY 4.0",
    ]);
    await store.install("test.credits");
    expect(store.installedCredits().map((c) => c.version)).toEqual(["1.1.0"]);
  });
});

describe("PackStore with the registry's signing key (S3.7)", () => {
  /** A store whose index is signed by a TEST key; `serve` picks what the server answers. */
  async function signed(
    serve: (index: Uint8Array, sig: Uint8Array) => [Uint8Array, Uint8Array | null],
  ) {
    const TEST = await generateSigningKeys();
    const { index } = await build();
    const bytes = new TextEncoder().encode(JSON.stringify(index));
    const [indexBody, sigBody] = serve(bytes, await signIndex(bytes, TEST.privateKey));
    const kept = new Map<string, unknown>();
    const store = (keys: string[]) =>
      new PackStore({
        base: BASE,
        keys,
        fetch: (async (input: RequestInfo | URL) => {
          const name = String(input).slice(BASE.length);
          if (name === "index.json") return new Response(indexBody as Uint8Array<ArrayBuffer>);
          if (name === "index.json.sig" && sigBody)
            return new Response(sigBody as Uint8Array<ArrayBuffer>);
          return new Response("", { status: 404 });
        }) as typeof fetch,
        kept: {
          read: async (url) => kept.get(url) ?? null,
          write: async (url, json) => void kept.set(url, json),
        },
        cache: async () => memoryShelf("cache"),
        app: { ready: Promise.resolve(), lists: () => false },
        installer: { add: async () => undefined, remove: async () => undefined },
      });
    return { TEST, store, kept };
  }

  it("accepts the index signed by a trusted key", async () => {
    const { TEST, store } = await signed((i, s) => [i, s]);
    const s = store([TEST.publicKey]);
    await s.ready;
    expect(s.problem).toBeNull();
    expect(s.packs().map((p) => p.id)).toEqual(["test.credits"]);
  });

  it("refuses a changed index, no signature and another key, without a kept copy instead", async () => {
    const changed = await signed((i, s) => [
      new TextEncoder().encode(new TextDecoder().decode(i).replace("Credit", "Kredit")),
      s,
    ]);
    // A copy kept from an earlier visit must not stand in for a refused index.
    changed.kept.set(`${BASE}index.json`, (await build()).index);
    const a = changed.store([changed.TEST.publicKey]);
    await a.ready;
    expect(a.index).toBeNull();
    expect(a.offline).toBe(false);
    expect(a.problem).toBe(
      "its index was refused: the signature does not match the index (it was changed after signing)",
    );
    const unsigned = await signed((i) => [i, null]);
    const b = unsigned.store([unsigned.TEST.publicKey]);
    await b.ready;
    expect(b.problem).toBe("its index was refused: the index is not signed");
    const other = await generateSigningKeys();
    const stranger = await signed((i, s) => [i, s]);
    const d = stranger.store([other.publicKey]);
    await d.ready;
    expect(d.problem).toMatch(
      /^its index was refused: the index was signed by a key that is not trusted/,
    );
  });
});
