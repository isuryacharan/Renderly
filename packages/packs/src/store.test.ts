// The store's side of the index (S3.8): store fields filled from manifests, packs grouped with
// their versions, yanked versions never offered, search, updates, credits, the index hook and the
// store as a shelf (copies checked against the index's hash).

import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildCatalogue, parseCatalogue, type CatalogueSource } from "./catalogue";
import { resolvePack } from "./resolve";
import {
  creditFromIndex,
  creditsText,
  indexLists,
  needsCredit,
  readStoreIndex,
  searchStore,
  storePacks,
  storeShelf,
  updateFor,
  verifyIndex,
} from "./store";
import { EXAMPLES, readFolder } from "./test-fixtures";

const TEST_STORE = join(import.meta.dirname, "../../../apps/store-site/test-store");

const sources = (): CatalogueSource[] => [
  { files: readFolder(join(TEST_STORE, "credit-tint-1.0.0")), builtin: false },
  { files: readFolder(join(TEST_STORE, "credit-tint-1.1.0")), builtin: false },
  { files: readFolder(join(EXAMPLES, "retro-vhs")), builtin: false },
  { files: readFolder(join(EXAMPLES, "teal-orange")), builtin: false },
];

const build = (yank?: string) =>
  buildCatalogue(sources(), () => ({}), {
    fields: true,
    extra: (id, version) =>
      `${id}@${version}` === yank
        ? { yanked: true, yankedReason: "withdrawn" }
        : { published: "2026-12-01" },
  });

describe("store index", () => {
  it("fills the store fields from each pack's manifest and items", async () => {
    const { index, problems } = await build();
    expect(problems).toEqual([]);
    const tint = index.packs.find((p) => p.id === "test.credits" && p.version === "1.0.0");
    expect(tint).toMatchObject({
      author: { name: "Store Test Author" },
      license: "CC-BY-4.0",
      attribution: "Credit Tint by Store Test Author, CC BY 4.0",
      published: "2026-12-01",
    });
    expect(index.packs.find((p) => p.id === "example.teal-orange")?.license).toBe("CC0-1.0");
    // Still an index the app reads, and the fields survive a round trip.
    expect(parseCatalogue(JSON.parse(JSON.stringify(index)))).toEqual(index);
  });

  it("reads an index without the store fields (the app's own, an older one)", async () => {
    const { index } = await build();
    const bare = {
      ...index,
      packs: index.packs.map(({ id, version, hash, name, builtin, archive, size }) => ({
        id,
        version,
        hash,
        name,
        builtin,
        archive,
        size,
      })),
    };
    expect(parseCatalogue(bare)?.packs).toHaveLength(4);
  });

  it("keeps fields it does not know out without refusing the index (later additions)", async () => {
    const { index } = await build();
    const later = {
      ...index,
      signedBy: "registry",
      packs: index.packs.map((p) => ({ ...p, x: 1 })),
    };
    expect(parseCatalogue(later)?.packs).toHaveLength(4);
  });

  it("reads bytes through the verification hook, refusing what is not an index", async () => {
    const { index } = await build();
    expect(await verifyIndex(new Uint8Array(), null)).toEqual({ ok: true });
    const bytes = new TextEncoder().encode(JSON.stringify(index));
    expect((await readStoreIndex(bytes)).ok).toBe(true);
    expect(await readStoreIndex(new TextEncoder().encode("{"))).toEqual({
      ok: false,
      reason: "it is not JSON",
    });
    expect(await readStoreIndex(new TextEncoder().encode("{}"))).toEqual({
      ok: false,
      reason: "it is not a pack index",
    });
  });
});

describe("store packs", () => {
  it("groups versions, newest first, and offers the newest", async () => {
    const { index } = await build();
    const packs = storePacks(index);
    expect(packs.map((p) => p.id)).toEqual([
      "test.credits",
      "example.retro-vhs",
      "example.teal-orange",
    ]);
    const tint = packs[0];
    expect(tint?.versions.map((v) => v.version)).toEqual(["1.1.0", "1.0.0"]);
    expect(tint?.latest.version).toBe("1.1.0");
    expect(tint?.items.map((i) => i.key)).toEqual(["test.credits/warm@1.1.0"]);
    expect(tint?.kinds).toEqual(["effect"]);
  });

  it("never offers a yanked version, or updates to one", async () => {
    const { index } = await build("test.credits@1.1.0");
    const tint = storePacks(index)[0];
    expect(tint?.latest.version).toBe("1.0.0");
    expect(tint?.versions[0]?.yanked).toBe(true);
    const old = index.packs.find((p) => p.version === "1.0.0" && p.id === "test.credits");
    expect(old && updateFor(index, old)).toBeUndefined();
  });

  it("finds an update past an installed version", async () => {
    const { index } = await build();
    const old = index.packs.find((p) => p.id === "test.credits" && p.version === "1.0.0");
    if (!old) throw new Error("missing");
    expect(updateFor(index, old)?.version).toBe("1.1.0");
    expect(updateFor(index, { ...old, version: "1.1.0" })).toBeUndefined();
  });

  it("searches names, authors, tags and categories, and filters by kind and category", async () => {
    const packs = storePacks((await build()).index);
    const ids = (q: Parameters<typeof searchStore>[1]) => searchStore(packs, q).map((p) => p.id);
    expect(ids({ query: "warm" })).toEqual(["test.credits"]);
    expect(ids({ query: "store test" })).toEqual(["test.credits"]);
    expect(ids({ query: "vhs" })).toEqual(["example.retro-vhs"]);
    expect(ids({ kind: "filter" })).toEqual(["example.teal-orange"]);
    expect(ids({ category: "looks" })).toEqual(["test.credits"]);
    expect(ids({ query: "nothing-like-this" })).toEqual([]);
  });
});

describe("credits", () => {
  it("lists CC-BY packs and credit lines, as text", async () => {
    const { index } = await build();
    const credit = (id: string) => {
      const pack = index.packs.find((p) => p.id === id);
      if (!pack) throw new Error(id);
      return creditFromIndex(index, pack);
    };
    expect(needsCredit(credit("test.credits"))).toBe(true);
    expect(needsCredit(credit("example.retro-vhs"))).toBe(false);
    const text = creditsText([credit("test.credits")]);
    expect(text).toContain("Credit Tint by Store Test Author, CC BY 4.0");
    expect(text).toContain("licensed under CC-BY-4.0");
  });
});

describe("the store as a shelf", () => {
  it("gives the archive of a listed copy, refuses one that does not hash to the index", async () => {
    const { index, archives } = await build();
    const pack = index.packs[0];
    if (!pack) throw new Error("missing");
    let tamper = false;
    const shelf = storeShelf({
      index: async () => index,
      url: (path) => `https://store.example/${path}`,
      fetch: (async (input: RequestInfo | URL) => {
        const name = String(input).slice("https://store.example/".length);
        const bytes = archives.get(tamper ? (index.packs[2]?.archive ?? "") : name);
        return bytes ? new Response(bytes) : new Response("", { status: 404 });
      }) as typeof fetch,
    });
    const pin = { id: pack.id, version: pack.version, hash: pack.hash };
    expect(indexLists(index, pin)).toBe(true);
    expect((await resolvePack(pin, [shelf])).ok).toBe(true);
    tamper = true;
    const refused = await resolvePack(pin, [shelf]);
    expect(refused.ok).toBe(false);
    expect(refused.ok ? "" : refused.reasons.join()).toMatch(/does not match its content hash/);
    // A copy the index does not list is not asked for.
    expect(await shelf.read({ ...pin, hash: "sha256-other" })).toBeNull();
  });

  it("says why when there is no store", async () => {
    const shelf = storeShelf({
      index: async () => null,
      url: (p) => p,
      fetch: fetch,
      unavailable: "the pack store is not available yet",
    });
    const result = await resolvePack({ id: "a.b", version: "1.0.0", hash: "x" }, [shelf]);
    expect(result).toEqual({ ok: false, reasons: ["the pack store is not available yet"] });
  });
});
