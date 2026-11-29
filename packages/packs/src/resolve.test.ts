import { describe, expect, it } from "vitest";
import {
  hashOf,
  hashToName,
  memoryShelf,
  nameToHash,
  packBytes,
  PackIntegrityError,
  pinFitsFolder,
  resolvePack,
  savePack,
  unavailableStore,
  verifiedPins,
  type PackPin,
  type PackShelf,
} from "./resolve";

const v1 = packBytes({ "pack.json": '{"version":"1.0.0"}', "fx/a.frag": "one" });
const v11 = packBytes({ "pack.json": '{"version":"1.1.0"}', "fx/a.frag": "two" });
const pinOf = async (version: string, files = v1): Promise<PackPin> => ({
  id: "test.pack",
  version,
  hash: await hashOf(files),
});

describe("pack cache", () => {
  it("refuses a copy whose files do not match the pin's hash", async () => {
    const cache = memoryShelf("cache");
    const pin = await pinOf("1.0.0");
    await expect(savePack(cache, pin, v11)).rejects.toBeInstanceOf(PackIntegrityError);
    expect(cache.entries.size).toBe(0);
    await savePack(cache, pin, v1);
    expect(cache.entries.size).toBe(1);
  });

  it("keeps several versions, and two copies of one version, side by side", async () => {
    const cache = memoryShelf("cache");
    const a = await pinOf("1.0.0");
    const b = await pinOf("1.1.0", v11);
    const other = packBytes({ "pack.json": '{"version":"1.0.0"}', "fx/a.frag": "edited" });
    const c = await pinOf("1.0.0", other);
    await savePack(cache, a, v1);
    await savePack(cache, b, v11);
    await savePack(cache, c, other);
    expect((await verifiedPins(cache)).map((p) => p.version).sort()).toEqual([
      "1.0.0",
      "1.0.0",
      "1.1.0",
    ]);
    const found = await resolvePack(a, [cache]);
    expect(found.ok && new TextDecoder().decode(found.files["fx/a.frag"])).toBe("one");
    const foundC = await resolvePack(c, [cache]);
    expect(foundC.ok && new TextDecoder().decode(foundC.files["fx/a.frag"])).toBe("edited");
  });

  it("checks integrity on read: a copy changed after it was kept is refused", async () => {
    const cache = memoryShelf("cache");
    const pin = await pinOf("1.0.0");
    await savePack(cache, pin, v1);
    const [key] = [...cache.entries.keys()];
    cache.entries.set(key ?? "", { ...v1, "fx/a.frag": new TextEncoder().encode("tampered") });
    const result = await resolvePack(pin, [cache]);
    expect(result).toEqual({
      ok: false,
      reasons: ["the copy in this browser's pack cache does not match its content hash"],
    });
    expect(await verifiedPins(cache)).toEqual([]);
  });

  it("names cache folders by hash and reads the names back", async () => {
    for (const files of [v1, v11, packBytes({ x: "?>>?" }), packBytes({ y: "~~~" })]) {
      const hash = await hashOf(files);
      const name = hashToName(hash);
      expect(name).toMatch(/^sha256-[A-Za-z0-9_-]{43}$/);
      expect(nameToHash(name)).toBe(hash);
    }
  });

  it("only keeps format pack ids in folders", async () => {
    const pin = await pinOf("1.0.0");
    expect(pinFitsFolder(pin)).toBe(true);
    expect(pinFitsFolder({ ...pin, id: "../outside" })).toBe(false);
    expect(pinFitsFolder({ ...pin, id: "a/b.c" })).toBe(false);
    expect(pinFitsFolder({ ...pin, version: "1.0" })).toBe(false);
  });
});

describe("resolution order", () => {
  it("is the project folder, then the cache, then the store", async () => {
    const pin = await pinOf("1.0.0");
    const project = memoryShelf("project");
    const cache = memoryShelf("cache");
    const store = memoryShelf("store");
    await savePack(store, pin, v1);
    let result = await resolvePack(pin, [project, cache, store]);
    expect(result.ok && result.from).toBe("store");
    expect(result.ok && result.skipped).toEqual([
      "it is not in the project folder",
      "it is not in this browser's pack cache",
    ]);
    await savePack(cache, pin, v1);
    result = await resolvePack(pin, [project, cache, store]);
    expect(result.ok && result.from).toBe("cache");
    await savePack(project, pin, v1);
    result = await resolvePack(pin, [project, cache, store]);
    expect(result.ok && result.from).toBe("project");
    expect(result.ok && result.skipped).toEqual([]);
  });

  it("passes over a bad copy to the next shelf", async () => {
    const pin = await pinOf("1.0.0");
    const project = memoryShelf("project");
    const cache = memoryShelf("cache");
    project.entries.set("x", v11);
    project.read = async () => v11;
    await savePack(cache, pin, v1);
    const result = await resolvePack(pin, [project, cache]);
    expect(result.ok && result.from).toBe("cache");
    expect(result.ok && result.skipped).toEqual([
      "the copy in the project folder does not match its content hash",
    ]);
  });

  it("treats a shelf that fails as not having it, and says why the store gave nothing", async () => {
    const pin = await pinOf("1.0.0");
    const failing: PackShelf = {
      name: "project",
      read: () => Promise.reject(new Error("permission denied")),
    };
    const result = await resolvePack(pin, [failing, memoryShelf("cache"), unavailableStore]);
    expect(result).toEqual({
      ok: false,
      reasons: [
        "the project folder could not be read (permission denied)",
        "it is not in this browser's pack cache",
        "the pack store is not available yet",
      ],
    });
  });

  it("finds a pin only by its exact version and hash", async () => {
    const cache = memoryShelf("cache");
    await savePack(cache, await pinOf("1.1.0", v11), v11);
    expect((await resolvePack(await pinOf("1.0.0"), [cache])).ok).toBe(false);
  });
});
