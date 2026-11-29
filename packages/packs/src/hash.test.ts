import { describe, expect, it } from "vitest";
import { packContentHash } from "./hash";
import { fileMapSource } from "./source";

describe("pack content hash", () => {
  it("is SHA-256 over the files in path order, written as core's PackRef wants it", async () => {
    const a = await packContentHash(fileMapSource({ "pack.json": "{}", "b.frag": "x" }));
    const b = await packContentHash(fileMapSource({ "b.frag": "x", "pack.json": "{}" }));
    expect(a).toBe(b);
    expect(a).toMatch(/^sha256-[A-Za-z0-9+/=]{44}$/);
  });

  it("changes when any byte, name or file changes", async () => {
    const base = await packContentHash(fileMapSource({ "pack.json": "{}", "b.frag": "x" }));
    for (const files of [
      { "pack.json": "{}", "b.frag": "y" },
      { "pack.json": "{}", "c.frag": "x" },
      { "pack.json": "{}", "b.frag": "x", "c.frag": "" },
      // The length is part of each entry: moving a byte between two files changes the hash.
      { "pack.json": "{}b", "b.frag": "" },
    ])
      expect(await packContentHash(fileMapSource(files))).not.toBe(base);
  });
});
