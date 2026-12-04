// renderly-pack commands, run in-process through `run` on temporary folders.

import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileMapSource, filesFromArchive, packContentHash, validatePack } from "@renderly/packs";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BUILD_FORMAT, type BuildInfo, sha256 } from "./build";
import { folderSource } from "./fs-source";
import { type Io, run } from "./main";
import { idFromFolder, nameFromFolder, newPack, TEMPLATES, templateTypes } from "./new";
import { previewPaths, toBase64Map } from "./previews";

let dir = "";
let out: string[] = [];
let err: string[] = [];
const io = (): Io => ({ cwd: dir, out: (l) => out.push(l), err: (l) => err.push(l) });
const cli = (...args: string[]) => run(args, io());

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "renderly-cli-"));
  out = [];
  err = [];
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("new", () => {
  it("has a template for each item type of the format so far", async () => {
    expect(await templateTypes()).toEqual(
      expect.arrayContaining(["effect", "filter", "transition"]),
    );
  });

  it.each(["effect", "transition", "filter"])(
    "makes a %s pack that validates with no issues",
    async (type) => {
      expect(await cli("new", type, "Glow Pack", "--id", "me.glow-pack")).toBe(0);
      const result = await validatePack(await folderSource(join(dir, "Glow Pack")));
      expect(result.issues).toEqual([]);
      expect(result.ok && result.pack.manifest).toMatchObject({
        id: "me.glow-pack",
        name: "Glow Pack",
      });
      expect(result.ok && result.pack.items.map((i) => i.type)).toEqual([type]);
      expect(out.join("\n")).toContain("Created me.glow-pack");
      expect(err).toEqual([]);
    },
  );

  it("derives the id and name from the folder", async () => {
    expect(idFromFolder("/x/My Cool_Effect!")).toBe("local.my-cool-effect");
    expect(idFromFolder("---")).toBe("local.my-pack");
    expect(nameFromFolder("/x/my-cool_effect")).toBe("My cool effect");
    expect(await cli("new", "effect", "sub/my-glow")).toBe(0);
    const manifest = JSON.parse(readFileSync(join(dir, "sub/my-glow/pack.json"), "utf8"));
    expect(manifest).toMatchObject({ id: "local.my-glow", name: "My glow" });
  });

  it("refuses an unknown type, a bad id and a folder that is not empty", async () => {
    expect(await cli("new", "hologram", "a")).toBe(1);
    expect(err.pop()).toMatch(
      /no template for "hologram"; there are: .*effect.*filter.*transition/,
    );
    expect(await cli("new", "effect", "a", "--id", "NoDots")).toBe(1);
    expect(err.pop()).toMatch(/is not a pack id/);
    expect(await cli("new", "effect", "a", "--id", "builtin.mine")).toBe(1);
    mkdirSync(join(dir, "full"));
    writeFileSync(join(dir, "full", "keep.txt"), "mine");
    expect(await cli("new", "effect", "full")).toBe(1);
    expect(err.pop()).toMatch(/not an empty folder/);
    expect(readFileSync(join(dir, "full", "keep.txt"), "utf8")).toBe("mine");
    expect(await cli("new", "effect")).toBe(2);
  });

  it("takes any template folder, so new item types need no code", async () => {
    const templates = join(dir, "templates");
    cpSync(TEMPLATES, templates, { recursive: true });
    cpSync(join(TEMPLATES, "effect"), join(templates, "zzz-new-kind"), { recursive: true });
    writeFileSync(join(templates, "zzz-new-kind", ".hidden"), "skipped");
    expect(await templateTypes(templates)).toContain("zzz-new-kind");
    const made = await newPack("zzz-new-kind", join(dir, "made"), { templates, id: "me.made" });
    expect(made.ok && made.files).not.toContain(".hidden");
    expect((await validatePack(await folderSource(join(dir, "made")))).issues).toEqual([]);
  });
});

describe("validate", () => {
  const glowPack = async () => {
    await cli("new", "effect", "glow", "--id", "me.glow");
    out = [];
    return join(dir, "glow");
  };

  it("prints file:line path — message with the severity, and exits 1 on errors", async () => {
    const folder = await glowPack();
    expect(await cli("validate", "glow")).toBe(0);
    expect(out).toEqual(["glow: me.glow@0.1.0, 1 item, valid (0 errors, 0 warnings)"]);
    out = [];
    writeFileSync(
      join(folder, "effects/my-effect/my-effect.frag"),
      "void main() {\n  o_color = texture(u_source, v_uv) * p_strength;\n}\n",
    );
    expect(await cli("validate", "glow")).toBe(1);
    expect(out).toEqual([
      'error   effects/my-effect/my-effect.frag:2 — "p_strength" is not a parameter of this item (declared: p_intensity, p_color)',
      "glow: not valid (1 error, 0 warnings)",
    ]);
  });

  it("prints JSON for machines, one result per target, including archives and missing paths", async () => {
    await glowPack();
    expect(await cli("build", "glow", "--out", "dist")).toBe(0);
    out = [];
    expect(await cli("validate", "glow", "dist/me.glow@0.1.0.zip", "nowhere", "--json")).toBe(1);
    const report = JSON.parse(out.join("\n"));
    expect(report.ok).toBe(false);
    expect(report.results.map((r: { kind: string; ok: boolean }) => [r.kind, r.ok])).toEqual([
      ["folder", true],
      ["archive", true],
      ["missing", false],
    ]);
    expect(report.results[0].pack).toEqual({
      id: "me.glow",
      version: "0.1.0",
      name: "Glow",
      items: [{ type: "effect", id: "my-effect", path: "effects/my-effect/effect.json" }],
    });
    expect(report.results[2].issues).toEqual([
      { file: "nowhere", path: "", message: "does not exist", severity: "error" },
    ]);
  });

  it("allows builtin ids only with --builtin", async () => {
    const builtin = join(import.meta.dirname, "..", "..", "..", "packs", "builtin", "effects");
    expect(await cli("validate", builtin)).toBe(1);
    expect(await cli("validate", builtin, "--builtin")).toBe(0);
  });

  it("refuses unknown options and commands with usage", async () => {
    expect(await cli("validate", "x", "--jsn")).toBe(2);
    expect(err.pop()).toMatch(/unknown option --jsn/);
    expect(await cli("publish", "x")).toBe(2);
    expect(await cli("validate")).toBe(2);
    expect(await cli("help")).toBe(0);
    expect(out.pop()).toMatch(/^renderly-pack: tools for Renderly pack authors/);
  });
});

describe("build", () => {
  it("writes the archive and its hashes, the same bytes every time", async () => {
    await cli("new", "filter", "look", "--id", "me.look");
    expect(await cli("build", "look", "--out", "a")).toBe(0);
    expect(await cli("build", "look", "--out", "b")).toBe(0);
    const zipA = readFileSync(join(dir, "a", "me.look@0.1.0.zip"));
    const zipB = readFileSync(join(dir, "b", "me.look@0.1.0.zip"));
    expect(zipA.equals(zipB)).toBe(true);
    const infoA = readFileSync(join(dir, "a", "me.look@0.1.0.json"), "utf8");
    expect(readFileSync(join(dir, "b", "me.look@0.1.0.json"), "utf8")).toBe(infoA);

    const info = JSON.parse(infoA) as BuildInfo;
    expect(info.format).toBe(BUILD_FORMAT);
    expect(info.archive).toEqual({
      file: "me.look@0.1.0.zip",
      size: zipA.byteLength,
      sha256: sha256(new Uint8Array(zipA)),
    });
    // The archive holds exactly the folder's files; the content hash is the folder's.
    const files = await filesFromArchive(new Uint8Array(zipA));
    expect(Object.keys(files)).toEqual(info.files.map((f) => f.path));
    for (const file of info.files) {
      const data = files[file.path] as Uint8Array;
      expect(file.size).toBe(data.byteLength);
      expect(file.sha256).toBe(sha256(data));
      expect(Buffer.from(data).equals(readFileSync(join(dir, "look", file.path)))).toBe(true);
    }
    expect(info.hash).toBe(await packContentHash(await folderSource(join(dir, "look"))));
    expect(info.hash).toBe(await packContentHash(fileMapSource(files)));
  });

  it("leaves dot-files out, as the loaders do", async () => {
    await cli("new", "effect", "fx", "--id", "me.fx");
    mkdirSync(join(dir, "fx", ".git"));
    writeFileSync(join(dir, "fx", ".git", "HEAD"), "ref");
    expect(await cli("build", "fx")).toBe(0);
    const info = JSON.parse(readFileSync(join(dir, "dist", "me.fx@0.1.0.json"), "utf8"));
    expect(info.files.map((f: { path: string }) => f.path)).toEqual([
      "effects/my-effect/effect.json",
      "effects/my-effect/my-effect.frag",
      "pack.json",
    ]);
  });

  it("writes nothing for an invalid pack", async () => {
    await cli("new", "effect", "bad", "--id", "me.bad");
    writeFileSync(join(dir, "bad", "pack.json"), "{");
    expect(await cli("build", "bad")).toBe(1);
    expect(err).toContain("bad: not valid, nothing was written");
    expect(() => readFileSync(join(dir, "dist", "me.bad@0.1.0.zip"))).toThrow();
  });
});

describe("preview", () => {
  // Rendering needs a browser and a GPU, so it is run by hand (see docs/packs/authoring.md);
  // here only the parts that do not.
  it("puts each item's files under <out>/<pack>@<version>/", () => {
    expect(previewPaths("out", "me.glow/my-effect@0.1.0")).toEqual({
      dir: join("out", "me.glow@0.1.0"),
      webm: join("out", "me.glow@0.1.0", "my-effect.webm"),
      webp: join("out", "me.glow@0.1.0", "my-effect.webp"),
    });
    expect(() => previewPaths("out", "nonsense")).toThrow();
  });

  it("sends files to the page as base64", () => {
    const map = toBase64Map({
      "a.bin": new Uint8Array([0, 255, 7]),
      "b.txt": new Uint8Array([104, 105]),
    });
    expect(map).toEqual({ "a.bin": "AP8H", "b.txt": "aGk=" });
  });

  it("refuses an invalid pack before starting a browser", async () => {
    await cli("new", "effect", "bad", "--id", "me.bad");
    writeFileSync(join(dir, "bad", "pack.json"), "{");
    expect(await cli("preview", "bad", "--port", "5409")).toBe(1);
    expect(err).toContain("bad: not valid, nothing was rendered");
  });
});
