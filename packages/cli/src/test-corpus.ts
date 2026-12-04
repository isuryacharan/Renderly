// The validator parity corpus: packs that are valid, nearly valid and broken in many ways, written
// to disk as folders and as zip archives, so a test can check that the CLI (Node file system) and
// the app (directory handles, the archive loader) report the same issues for each. The cases
// follow the invalid-pack table of packages/packs/src/validate.test.ts (every part of the format:
// files, pack.json, items, parameters, expressions, passes and targets, shader text, transitions,
// LUTs), plus the example packs, the app's own packs, the CLI's templates and broken archives.

import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { writeZip } from "@renderly/packs";
import { TEMPLATES } from "./new";

type Files = Record<string, string | Uint8Array>;
/* eslint-disable @typescript-eslint/no-explicit-any -- the cases edit JSON of any shape */
type Json = any;

const REPO = join(import.meta.dirname, "..", "..", "..");

const CUBE2 = [
  "LUT_3D_SIZE 2",
  "0 0 0",
  "1 0 0",
  "0 1 0",
  "1 1 0",
  "0 0 1",
  "1 0 1",
  "0 1 1",
  "1 1 1",
  "",
].join("\n");

function basePack(): Files {
  return {
    "pack.json": JSON.stringify({
      format: "renderly-pack",
      formatVersion: 1,
      id: "test.pack",
      version: "1.2.3",
      name: "Test pack",
      author: { name: "Someone" },
      license: "MIT",
      requires: { renderly: ">=1.0", inputs: [] },
      items: [
        { type: "effect", path: "e/effect.json" },
        { type: "transition", path: "t/transition.json" },
        { type: "filter", path: "f/filter.json" },
      ],
    }),
    "e/effect.json": JSON.stringify({
      id: "glow",
      name: "Glow",
      shader: "glsl300es",
      params: [
        { key: "intensity", type: "range", min: 0, max: 1, default: 0.5 },
        { key: "spread", type: "range", min: 0, max: 10, default: 2 },
      ],
      uniforms: { u_amount: "pow(intensity, 2.0) * spread" },
      targets: [{ name: "half", scale: 0.5 }],
      passes: [
        { frag: "a.frag", inputs: ["source"], target: "half" },
        { frag: "b.frag", inputs: ["source", "half"], target: "out" },
      ],
    }),
    "e/a.frag":
      "void main() {\n  o_color = rl_blur5(u_source, v_uv, vec2(u_amount / u_resolution.x, 0.0));\n}\n",
    "e/b.frag":
      "void main() {\n  o_color = mix(texture(u_source, v_uv), texture(t_half, v_uv), p_intensity);\n}\n",
    "t/transition.json": JSON.stringify({
      id: "fade",
      name: "Fade",
      shader: "glsl300es",
      defaultDuration: 1,
      overlap: true,
      passes: [{ frag: "t.frag", inputs: ["from", "to"], target: "out" }],
    }),
    "t/t.frag":
      "void main() { o_color = mix(texture(u_from, v_uv), texture(u_to, v_uv), u_progress); }\n",
    "f/filter.json": JSON.stringify({ id: "look", name: "Look", lut: "look.cube" }),
    "f/look.cube": CUBE2,
  };
}

type Mutation = (files: Files) => void;

const json =
  (file: string, change: (value: Json) => void): Mutation =>
  (files) => {
    const value = JSON.parse(files[file] as string);
    change(value);
    files[file] = JSON.stringify(value);
  };
const pack = (change: (p: Json) => void) => json("pack.json", change);
const effect = (change: (e: Json) => void) => json("e/effect.json", change);
const transition = (change: (t: Json) => void) => json("t/transition.json", change);
const filter = (change: (f: Json) => void) => json("f/filter.json", change);
const param = (index: number, change: (p: Json) => void) => effect((e) => change(e.params[index]));
const addParam = (p: unknown) => effect((e) => e.params.push(p));
const text =
  (file: string, content: string | Uint8Array): Mutation =>
  (files) => {
    files[file] = content;
  };
const remove =
  (file: string): Mutation =>
  (files) => {
    Reflect.deleteProperty(files, file);
  };
const all =
  (...changes: Mutation[]): Mutation =>
  (files) => {
    for (const change of changes) change(files);
  };
/* eslint-enable @typescript-eslint/no-explicit-any */

/** The first bytes of a PNG of the given size (all the validator reads). */
function png(width: number, height: number): Uint8Array {
  const out = new Uint8Array(33);
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const view = new DataView(out.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return out;
}

/** Mutations of the base pack, by case name (file-system-safe names). */
const MUTATIONS: Record<string, Mutation> = {
  "base-valid": () => {},
  "no-pack-json": remove("pack.json"),
  "pack-json-not-json": text("pack.json", "{ nope"),
  "pack-json-not-utf8": text("pack.json", new Uint8Array([0x7b, 0xff, 0xfe, 0x7d])),
  "wrong-format": pack((p) => (p.format = "other")),
  "format-version-2": pack((p) => (p.formatVersion = 2)),
  "no-id": pack((p) => delete p.id),
  "id-not-dotted": pack((p) => (p.id = "vhs")),
  "id-upper-case": pack((p) => (p.id = "Community.VHS")),
  "id-builtin": pack((p) => (p.id = "builtin.color")),
  "version-short": pack((p) => (p.version = "1.0")),
  "version-prerelease": pack((p) => (p.version = "1.0.0-beta")),
  "licence-gpl": pack((p) => (p.license = "GPL-3.0-only")),
  "licence-ofl": pack((p) => (p.license = "OFL-1.1")),
  "cc-by-without-attribution": pack((p) => (p.license = "CC-BY-4.0")),
  "misspelt-field": pack((p) => (p.licence = "MIT")),
  "author-http": pack((p) => (p.author.url = "http://x.example")),
  "requires-not-a-range": pack((p) => (p.requires.renderly = "newest")),
  "unknown-ai-input": pack((p) => (p.requires.inputs = ["telepathy"])),
  "no-items": pack((p) => (p.items = [])),
  "unknown-item-type": pack((p) => (p.items[0].type = "sticker")),
  "item-file-missing": remove("e/effect.json"),
  "item-path-wrong-case": pack((p) => (p.items[0].path = "e/Effect.json")),
  "item-path-outside": pack((p) => (p.items[0].path = "../effect.json")),
  "item-path-url": pack((p) => (p.items[0].path = "https://x.example/e.json")),
  "item-listed-twice": pack((p) => p.items.push({ type: "effect", path: "e/effect.json" })),
  "item-ids-clash": transition((t) => (t.id = "glow")),
  "item-id-with-space": effect((e) => (e.id = "my glow")),
  "item-not-json": text("e/effect.json", "[1,"),
  "item-unknown-field": effect((e) => (e.colour = 1)),
  "preview-missing": effect((e) => (e.preview = "preview.webm")),
  "preview-gif": effect((e) => (e.preview = "preview.gif")),
  "shader-language-wgsl": effect((e) => (e.shader = "wgsl")),
  "slot-unknown": effect((e) => (e.slot = "mask")),
  "param-type-unknown": param(0, (p) => (p.type = "slider")),
  "param-default-out-of-range": param(0, (p) => (p.default = 2)),
  "param-min-above-max": param(0, (p) => (p.min = 5)),
  "param-no-default": param(0, (p) => delete p.default),
  "param-key-twice": param(1, (p) => (p.key = "intensity")),
  "param-custom-key-no-label": param(1, (p) => (p.key = "wobble")),
  "param-key-reserved": addParam({
    key: "time",
    type: "range",
    min: 0,
    max: 1,
    default: 0,
    label: "Time",
  }),
  "param-key-not-camel": param(1, (p) => (p.key = "Spread_1")),
  "param-vocabulary-type": addParam({ key: "color", type: "range", min: 0, max: 1, default: 0 }),
  "param-toggle-number": addParam({ key: "invert", type: "toggle", default: 1 }),
  "param-color-name": addParam({ key: "color", type: "color", default: "orange" }),
  "param-point-far": addParam({ key: "center", type: "point", default: [0.5, 9] }),
  "param-angle-outside": addParam({
    key: "angle",
    type: "angle",
    default: 200,
    min: -180,
    max: 180,
  }),
  "param-gradient-one-stop": addParam({
    key: "gradient",
    type: "gradient",
    default: [{ at: 0, color: "#000000" }],
  }),
  "param-image-missing": addParam({ key: "image", type: "image", default: "paper.png" }),
  "param-label-long": param(1, (p) => (p.label = "x".repeat(61))),
  "uniform-name-bad": effect((e) => (e.uniforms = { amount: "1.0" })),
  "uniform-host-name": effect((e) => (e.uniforms.u_time = "1.0")),
  "expression-unknown-variable": effect((e) => (e.uniforms.u_amount = "intensty * 2.0")),
  "expression-unknown-function": effect((e) => (e.uniforms.u_amount = "spread * noise(1.0)")),
  "expression-unclosed": effect((e) => (e.uniforms.u_amount = "pow(intensity, 2.0")),
  "expression-empty": effect((e) => (e.uniforms.u_amount = "")),
  "expression-progress-in-effect": effect((e) => (e.uniforms.u_amount = "progress")),
  "bloom-bad": effect((e) => (e.bloom = "intensity *")),
  "no-passes": effect((e) => (e.passes = [])),
  "target-named-out": effect((e) => e.targets.push({ name: "out" })),
  "target-twice": effect((e) => e.targets.push({ name: "half" })),
  "target-too-small": effect((e) => (e.targets[0].scale = 0.01)),
  "pass-unknown-target": effect((e) => (e.passes[0].target = "quarter")),
  "pass-reads-transition-input": effect((e) => (e.passes[0].inputs = ["from"])),
  "pass-reads-target-early": effect((e) => (e.passes[0].inputs = ["source", "half"])),
  "last-pass-not-out": effect((e) => (e.passes[1].target = "half")),
  "pass-file-missing": remove("e/b.frag"),
  "pass-file-not-frag": effect((e) => (e.passes[0].frag = "a.glsl")),
  "ai-input-undeclared": effect((e) => (e.inputs = ["personMask"])),
  "shader-version-line": text(
    "e/a.frag",
    "#version 300 es\nvoid main() { o_color = texture(u_source, v_uv); }\n",
  ),
  "shader-declares-uniform": text(
    "e/a.frag",
    "void main() { o_color = texture(u_source, v_uv); }\nuniform float u_x;\n",
  ),
  "shader-glsl-100": text(
    "e/a.frag",
    "void main() {\n  gl_FragColor = texture2D(u_source, v_uv);\n}\n",
  ),
  "shader-no-main": text("e/a.frag", "vec4 f() { return texture(u_source, v_uv); }\n"),
  "shader-unknown-prelude": text(
    "e/a.frag",
    "void main() { o_color = rl_glow(u_source, v_uv); }\n",
  ),
  "shader-unknown-uniform": text(
    "e/a.frag",
    "void main() { o_color = texture(u_source, v_uv) * u_strength; }\n",
  ),
  "shader-unlisted-input": text("e/a.frag", "void main() { o_color = texture(t_half, v_uv); }\n"),
  "shader-several-problems": text(
    "e/b.frag",
    "#extension GL_OES_foo : enable\nvoid main() {\n  o_color = texture(u_from, v_uv) * p_strength * u_progress;\n}\n",
  ),
  "transition-no-duration": transition((t) => delete t.defaultDuration),
  "transition-long": transition((t) => (t.defaultDuration = 30)),
  "transition-no-overlap": transition((t) => delete t.overlap),
  "transition-easing-unknown": transition((t) => (t.easing = "bounce")),
  "transition-reads-source": transition((t) => (t.passes[0].inputs = ["source"])),
  "lut-missing": remove("f/look.cube"),
  "lut-3dl": filter((f) => (f.lut = "look.3dl")),
  "lut-intensity-2": filter((f) => (f.intensity = 2)),
  "lut-1d": text("f/look.cube", "LUT_1D_SIZE 2\n0 0 0\n1 1 1\n"),
  "lut-short": text("f/look.cube", CUBE2.split("\n").slice(0, 6).join("\n")),
  "lut-not-a-number": text("f/look.cube", CUBE2.replace("1 1 0", "1 one 0")),
  "lut-domain": text("f/look.cube", `DOMAIN_MAX 2 2 2\n${CUBE2}`),
  "png-lut-no-layout": all(
    filter((f) => (f.lut = "look.png")),
    text("f/look.png", png(64, 8)),
  ),
  "png-lut-wrong-size": all(
    filter((f) => ((f.lut = "look.png"), (f.lutLayout = "strip"))),
    text("f/look.png", png(60, 8)),
  ),
  "png-lut-not-png": all(
    filter((f) => ((f.lut = "look.png"), (f.lutLayout = "hald"))),
    text("f/look.png", "not a png at all, really not"),
  ),
  "dot-files-skipped": all(
    text(".git/config", "[core]\n"),
    text("e/.DS_Store", new Uint8Array([0, 1, 2, 3])),
  ),
  // A broken pack.json stops the validator before the items, so this one keeps it valid.
  "many-problems": all(
    param(0, (p) => (p.default = 9)),
    transition((t) => (t.easing = "bounce")),
    text("t/t.frag", "void main() { o_color = texture(u_source, v_uv); }\n"),
    remove("f/look.cube"),
  ),
  "warning-unused-target": effect((e) => e.targets.push({ name: "spare", scale: 0.25 })),
};

/** Every file under a folder (dot-files included: the loaders must skip them). */
function readTree(folder: string): Record<string, Uint8Array> {
  const out: Record<string, Uint8Array> = {};
  const walk = (dir: string, prefix: string) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full, `${prefix}${name}/`);
      else out[prefix + name] = new Uint8Array(readFileSync(full));
    }
  };
  walk(folder, "");
  return out;
}

export interface CorpusCase {
  name: string;
  /** Validate with `builtin.` ids allowed (the app's own packs). */
  builtin: boolean;
  /** The pack as a folder, or null for cases that exist only as an archive. */
  folder: string | null;
  /** The pack as a zip archive. */
  archive: string;
}

const encoder = new TextEncoder();
const bytes = (data: string | Uint8Array) =>
  typeof data === "string" ? encoder.encode(data) : data;

function writeFolder(folder: string, files: Files): void {
  for (const [path, data] of Object.entries(files)) {
    const full = join(folder, ...path.split("/"));
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, bytes(data));
  }
}

/** Writes the corpus under `root` (`<name>/` and `<name>.zip` per case). */
export async function writeCorpus(root: string): Promise<CorpusCase[]> {
  const cases: CorpusCase[] = [];
  const add = async (name: string, files: Files, builtin = false) => {
    const folder = join(root, name);
    writeFolder(folder, files);
    const archive = join(root, `${name}.zip`);
    const entries: Record<string, Uint8Array> = {};
    for (const [path, data] of Object.entries(files)) entries[path] = bytes(data);
    writeFileSync(archive, await writeZip(entries));
    cases.push({ name, builtin, folder, archive });
  };
  for (const [name, change] of Object.entries(MUTATIONS)) {
    const files = basePack();
    change(files);
    await add(name, files);
  }
  const examples = join(REPO, "docs", "packs", "examples");
  for (const name of readdirSync(examples).sort())
    await add(`example-${name}`, readTree(join(examples, name)));
  const builtin = join(REPO, "packs", "builtin");
  for (const name of readdirSync(builtin).sort()) {
    await add(`builtin-${name}`, readTree(join(builtin, name)), true);
    // The same pack without permission for its reserved id.
    await add(`builtin-${name}-refused`, readTree(join(builtin, name)));
  }
  for (const name of readdirSync(TEMPLATES).sort())
    await add(`template-${name}`, readTree(join(TEMPLATES, name)));
  // Archives that are broken as archives.
  const broken: Record<string, Uint8Array> = {
    "archive-not-a-zip": encoder.encode("this is not a zip archive at all"),
    "archive-truncated": (
      await writeZip({ "pack.json": bytes(basePack()["pack.json"] as string) })
    ).subarray(0, 40),
    "archive-empty": new Uint8Array(0),
  };
  for (const [name, data] of Object.entries(broken)) {
    const archive = join(root, `${name}.zip`);
    writeFileSync(archive, data);
    cases.push({ name, builtin: false, folder: null, archive });
  }
  return cases;
}
