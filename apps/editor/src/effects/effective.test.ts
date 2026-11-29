import type { EffectItemData } from "@renderly/engine";
import { describe, expect, it } from "vitest";
import { effectiveItems, newerItem } from "./effective";

const item = (version: string, hash: string, id = "fx"): EffectItemData =>
  ({ pack: "test.pack", version, hash, item: { id }, passFiles: [], shaders: {} }) as never;
const key = (i: EffectItemData) => `${i.pack}/${i.item.id}@${i.version}`;
const map = (...items: EffectItemData[]) => new Map(items.map((i) => [key(i), i]));

describe("the items a project runs with", () => {
  it("uses the installed copy when it is the pinned one, or nothing pins its version", () => {
    const a = item("1.0.0", "sha256-A");
    const b = item("1.1.0", "sha256-B");
    const out = effectiveItems(map(a, b), new Map(), [
      { id: "test.pack", version: "1.0.0", hash: "sha256-A" },
    ]);
    expect([...out.values()]).toEqual([a, b]);
  });

  it("leaves out an installed copy with other contents than the pin: missing, not swapped", () => {
    const installed = item("1.0.0", "sha256-OTHER");
    const pins = [{ id: "test.pack", version: "1.0.0", hash: "sha256-A" }];
    expect(effectiveItems(map(installed), new Map(), pins).size).toBe(0);
    // Once the project's own copy is resolved, that one runs.
    const resolved = item("1.0.0", "sha256-A");
    expect(effectiveItems(map(installed), map(resolved), pins).get(key(resolved))).toBe(resolved);
  });

  it("keeps the installed object when the project's copy is the same one", () => {
    const installed = item("1.0.0", "sha256-A");
    const resolved = item("1.0.0", "sha256-A");
    const pins = [{ id: "test.pack", version: "1.0.0", hash: "sha256-A" }];
    expect(effectiveItems(map(installed), map(resolved), pins).get(key(installed))).toBe(installed);
  });

  it("never uses a resolved copy for a version the project no longer pins with that hash", () => {
    const resolved = item("1.0.0", "sha256-A");
    expect(effectiveItems(new Map(), map(resolved), []).size).toBe(0);
  });
});

describe("a newer version", () => {
  it("is the highest installed version of the same item past the clip's", () => {
    const all = [
      item("1.0.0", "a"),
      item("1.2.0", "c"),
      item("1.10.0", "d"),
      item("2.0.0", "e", "x"),
    ];
    expect(newerItem(all, "test.pack", "fx", "1.0.0")?.version).toBe("1.10.0");
    expect(newerItem(all, "test.pack", "fx", "1.10.0")).toBeUndefined();
    expect(newerItem(all, "other.pack", "fx", "1.0.0")).toBeUndefined();
  });
});
