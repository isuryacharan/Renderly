// Pack Studio's reading of a pack in development: the same validator as everything else, items
// under a development version, problems as lines, the folder's fingerprint and kept values.

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { effectDataKey } from "@renderly/engine";
import type { Param } from "@renderly/packs";
import {
  compileProblems,
  developmentItem,
  folderSignature,
  issueLine,
  keptValues,
  readPack,
} from "./pack";

const EXAMPLES = join(__dirname, "../../../../docs/packs/examples");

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

describe("readPack", () => {
  it("gives an effect pack's items under a development version", async () => {
    const read = await readPack(folder(join(EXAMPLES, "retro-vhs")));
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.id).toBe("example.retro-vhs");
    expect(read.items.map(effectDataKey)).toEqual(["example.retro-vhs/retro-vhs@1.0.0+studio"]);
    expect(read.items[0]?.hash).toMatch(/^sha256-/);
    expect(read.items[0]?.kind ?? "effect").toBe("effect");
  });

  it("gives a transition pack's transitions", async () => {
    const read = await readPack(folder(join(EXAMPLES, "soft-wipe")));
    expect(read.ok && read.items.map((i) => [i.kind, effectDataKey(i)])).toEqual([
      ["transition", "example.soft-wipe/soft-wipe@1.0.0+studio"],
    ]);
  });

  it("returns every problem of a pack that does not validate, with its file and path", async () => {
    const files = folder(join(EXAMPLES, "retro-vhs"));
    const effect = "effects/retro-vhs/effect.json";
    files[effect] = new TextEncoder().encode(
      new TextDecoder().decode(files[effect]).replace('"default": 0.6', '"default": 7'),
    );
    const read = await readPack(files);
    expect(read.ok).toBe(false);
    const lines = read.issues.filter((i) => i.severity === "error").map(issueLine);
    expect(lines.some((l) => l.startsWith(`${effect} $.params[0].default: `))).toBe(true);
  });

  it("allows the app's own packs, which are developed here too", async () => {
    const files = folder(join(EXAMPLES, "retro-vhs"));
    const manifest = JSON.parse(new TextDecoder().decode(files["pack.json"])) as { id: string };
    manifest.id = "builtin.studio-test";
    files["pack.json"] = new TextEncoder().encode(JSON.stringify(manifest));
    const read = await readPack(files);
    expect(read.ok && read.items.map(effectDataKey)).toEqual([
      "builtin.studio-test/retro-vhs@1.0.0+studio",
    ]);
  });
});

describe("development items", () => {
  it("adds the development version once", async () => {
    const read = await readPack(folder(join(EXAMPLES, "retro-vhs")));
    if (!read.ok) throw new Error("does not load");
    const item = read.items[0];
    if (!item) throw new Error("no item");
    expect(developmentItem(item)).toBe(item);
    expect(developmentItem({ ...item, version: "2.0.0" }).version).toBe("2.0.0+studio");
  });
});

describe("compileProblems", () => {
  it("splits the runtime's message into one problem a line, without the item's name", () => {
    expect(
      compileProblems(
        "Retro VHS (example.retro-vhs/retro-vhs@1.0.0+studio) cannot run: effects/retro-vhs/vhs.frag line 21: 'notDeclared' : undeclared identifier; effects/retro-vhs/vhs.frag line 21: 'constructor' : not enough data provided for construction",
      ),
    ).toEqual([
      "effects/retro-vhs/vhs.frag line 21: 'notDeclared' : undeclared identifier",
      "effects/retro-vhs/vhs.frag line 21: 'constructor' : not enough data provided for construction",
    ]);
    expect(compileProblems("something else")).toEqual(["something else"]);
  });
});

describe("folderSignature", () => {
  it("changes with a file's size or time, not with the order files are listed in", () => {
    const a = { path: "pack.json", size: 10, modified: 1 };
    const b = { path: "a.frag", size: 20, modified: 2 };
    expect(folderSignature([a, b])).toBe(folderSignature([b, a]));
    expect(folderSignature([a, { ...b, size: 21 }])).not.toBe(folderSignature([a, b]));
    expect(folderSignature([a, { ...b, modified: 3 }])).not.toBe(folderSignature([a, b]));
  });
});

describe("keptValues", () => {
  const range = (max: number): Param =>
    ({ key: "amount", type: "range", min: 0, max, default: 0 }) as Param;
  it("keeps a value that still fits and drops one that does not, or whose parameter went", () => {
    expect(keptValues([range(1)], { amount: 0.5, gone: 1 })).toEqual({ amount: 0.5 });
    expect(keptValues([range(0.25)], { amount: 0.5 })).toEqual({});
  });
});
