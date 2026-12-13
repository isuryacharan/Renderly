import { readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  evaluateExpression,
  loadPackFromArchive,
  loadPackFromDirectory,
  loadPackFromFiles,
  type PackIssue,
} from "./index";
import { EXAMPLES, folderHandle, readFolder, writeZip } from "./test-fixtures";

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

type Files = Record<string, string | Uint8Array>;

/** A small Lottie in the supported subset: a red square turning once over 30 frames. */
const LOTTIE = {
  v: "5.7.0",
  fr: 30,
  ip: 0,
  op: 30,
  w: 100,
  h: 100,
  layers: [
    {
      ty: 4,
      ind: 1,
      ip: 0,
      op: 30,
      st: 0,
      ks: {
        p: { a: 0, k: [50, 50] },
        r: {
          a: 1,
          k: [
            { t: 0, s: [0], o: { x: [0.4], y: [0] }, i: { x: [0.6], y: [1] } },
            { t: 30, s: [360] },
          ],
        },
      },
      shapes: [
        {
          ty: "gr",
          it: [
            { ty: "rc", p: { a: 0, k: [0, 0] }, s: { a: 0, k: [40, 40] }, r: { a: 0, k: 4 } },
            { ty: "fl", c: { a: 0, k: [1, 0, 0, 1] }, o: { a: 0, k: 100 } },
            { ty: "tr", p: { a: 0, k: [0, 0] } },
          ],
        },
      ],
    },
  ],
};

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
        { type: "animation", path: "a/pop.json" },
        { type: "curve", path: "c/ramp.json" },
        { type: "sticker", path: "s/star.json" },
        { type: "sticker", path: "s/spin.json" },
        { type: "adjustment", path: "d/warm.json" },
        { type: "textAnimation", path: "x/rise.json" },
        { type: "captionStyle", path: "k/karaoke.json" },
        { type: "generator", path: "g/generator.json" },
      ],
    }),
    "k/karaoke.json": JSON.stringify({
      id: "karaoke",
      name: "Karaoke",
      description: "Words light up as they are spoken.",
      tags: ["karaoke", "bold"],
      base: {
        font: { family: "Geist", weight: 800, axes: { wdth: 100 } },
        size: 72,
        letterSpacing: 0.02,
        lineSpacing: 1.1,
        align: "center",
        case: "upper",
        fill: { kind: "solid", color: "#ffffff" },
        strokes: [{ color: "#000000", width: 6 }],
        shadow: { enabled: true, color: "#00000099", offset: [0, 4], blur: 10 },
        glow: { enabled: false },
        box: { enabled: true, color: "#00000080", padding: [24, 12], radius: 8, extent: "line" },
      },
      emphasis: { fill: { color: "#ff5a36" }, size: 80 },
      words: [
        {
          unit: "character",
          select: "all",
          drive: "word",
          properties: {
            fill: [
              { t: 0, v: "#ffd23c00" },
              { t: 1, v: "#ffd23cff", ease: "hold" },
            ],
          },
        },
        {
          select: "active",
          emphasis: "only",
          drive: "enter",
          duration: 0.2,
          properties: {
            scale: [
              { t: 0, v: 1, ease: "easeOut" },
              { t: 0.5, v: 1.15 },
              { t: 1, v: 1 },
            ],
          },
        },
      ],
      pageIn: {
        duration: 0.25,
        animators: [
          {
            unit: "all",
            properties: {
              opacity: [
                { t: 0, v: 0 },
                { t: 1, v: 1 },
              ],
            },
          },
        ],
      },
      pageOut: {
        duration: 0.2,
        animators: [
          {
            unit: "word",
            properties: {
              position: [
                { t: 0, v: [0, 0] },
                { t: 1, v: [0, -0.3] },
              ],
            },
          },
        ],
      },
      placement: { anchor: "bottom", margin: 0.12, side: "center", maxWidth: 0.8 },
      show: "page",
    }),
    "x/rise.json": JSON.stringify({
      id: "rise",
      name: "Rise",
      kind: "in",
      duration: 0.6,
      animators: [
        {
          unit: "character",
          spread: 0.6,
          properties: {
            opacity: [
              { t: 0, v: 0 },
              { t: 1, v: 1 },
            ],
            position: [
              { t: 0, v: [0, 0.5], ease: "easeOut" },
              { t: 1, v: [0, 0] },
            ],
            fill: [
              { t: 0, v: "#ffd23f" },
              { t: 1, v: "#ffd23f00" },
            ],
          },
        },
      ],
    }),
    "a/pop.json": JSON.stringify({
      id: "pop",
      name: "Pop",
      kind: "in",
      duration: 0.5,
      keys: {
        opacity: [
          { t: 0, v: 0 },
          { t: 1, v: 1 },
        ],
        scale: [
          { t: 0, v: 0.2, ease: [0.34, 1.56, 0.64, 1] },
          { t: 1, v: 1 },
        ],
      },
    }),
    "c/ramp.json": JSON.stringify({
      id: "ramp",
      name: "Ramp",
      kind: "speed",
      points: [
        { x: 0, v: 1 },
        { x: 1, v: 4 },
      ],
    }),
    "s/star.json": JSON.stringify({ id: "star", name: "Star", kind: "image", file: "star.png" }),
    "s/star.png": png(16, 16),
    "s/spin.json": JSON.stringify({
      id: "spin",
      name: "Spin",
      kind: "lottie",
      file: "spin.lottie.json",
    }),
    "s/spin.lottie.json": JSON.stringify(LOTTIE),
    "d/warm.json": JSON.stringify({
      id: "warm",
      name: "Warm",
      values: { temperature: 0.3, saturation: 0.1 },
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
    "g/generator.json": JSON.stringify({
      id: "waves",
      name: "Waves",
      shader: "glsl300es",
      params: [{ key: "color", type: "color", default: "#336699", alpha: true }],
      uniforms: { u_phase: "time * 2" },
      passes: [{ frag: "g.frag", target: "out" }],
    }),
    "g/g.frag":
      "void main() { o_color = rl_premultiply(p_color) * (0.5 + 0.5 * sin(v_uv.x * 9.0 + u_phase)); }\n",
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

function json(
  file: string,
  change: (value: Record<string, unknown> & { [k: string]: never }) => void,
): Mutation {
  return (files) => {
    const value = JSON.parse(files[file] as string);
    change(value);
    files[file] = JSON.stringify(value);
  };
}
/* eslint-disable @typescript-eslint/no-explicit-any -- the cases edit JSON of any shape */
const pack = (change: (p: any) => void) => json("pack.json", change as never);
const effect = (change: (e: any) => void) => json("e/effect.json", change as never);
const transition = (change: (t: any) => void) => json("t/transition.json", change as never);
const generator = (change: (g: any) => void) => json("g/generator.json", change as never);
const filter = (change: (f: any) => void) => json("f/filter.json", change as never);
const param = (index: number, change: (p: any) => void) => effect((e) => change(e.params[index]));
const addParam = (p: unknown) => effect((e) => e.params.push(p));
const animation = (change: (a: any) => void) => json("a/pop.json", change as never);
const curve = (change: (c: any) => void) => json("c/ramp.json", change as never);
const sticker = (change: (s: any) => void) => json("s/star.json", change as never);
const lottieSticker = (change: (s: any) => void) => json("s/spin.json", change as never);
const lottie = (change: (l: any) => void) => json("s/spin.lottie.json", change as never);
const adjustment = (change: (a: any) => void) => json("d/warm.json", change as never);
const textAnimation = (change: (a: any) => void) => json("x/rise.json", change as never);
const animator = (change: (a: any) => void) => textAnimation((x) => change(x.animators[0]));
const captionStyle = (change: (k: any) => void) => json("k/karaoke.json", change as never);
const wordAnimator = (change: (a: any) => void) => captionStyle((k) => change(k.words[0]));
/* eslint-enable @typescript-eslint/no-explicit-any */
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

interface Case {
  name: string;
  change: Mutation;
  file: string;
  path: string;
  message: string | RegExp;
  line?: number;
}

const INVALID: Case[] = [
  // ---- files ----
  {
    name: "no pack.json",
    change: remove("pack.json"),
    file: "pack.json",
    path: "",
    message: "is missing",
  },
  {
    name: "pack.json not JSON",
    change: text("pack.json", "{ nope"),
    file: "pack.json",
    path: "",
    message: "is not valid JSON",
  },
  {
    name: "pack.json not UTF-8",
    change: text("pack.json", new Uint8Array([0x7b, 0xff, 0xfe, 0x7d])),
    file: "pack.json",
    path: "",
    message: "is not UTF-8 text",
  },
  // ---- pack.json fields ----
  {
    name: "wrong format",
    change: pack((p) => (p.format = "other")),
    file: "pack.json",
    path: "$.format",
    message: 'must be "renderly-pack"',
  },
  {
    name: "future format version",
    change: pack((p) => (p.formatVersion = 2)),
    file: "pack.json",
    path: "$.formatVersion",
    message: "must be 1",
  },
  {
    name: "missing id",
    change: pack((p) => delete p.id),
    file: "pack.json",
    path: "$.id",
    message: "is required",
  },
  {
    name: "id not reverse-dotted",
    change: pack((p) => (p.id = "vhs")),
    file: "pack.json",
    path: "$.id",
    message: "reverse-dotted",
  },
  {
    name: "id with capitals",
    change: pack((p) => (p.id = "Community.VHS")),
    file: "pack.json",
    path: "$.id",
    message: "reverse-dotted",
  },
  {
    name: "builtin namespace",
    change: pack((p) => (p.id = "builtin.color")),
    file: "pack.json",
    path: "$.id",
    message: "reserved",
  },
  {
    name: "version not semver",
    change: pack((p) => (p.version = "1.0")),
    file: "pack.json",
    path: "$.version",
    message: "MAJOR.MINOR.PATCH",
  },
  {
    name: "pre-release version",
    change: pack((p) => (p.version = "1.0.0-beta")),
    file: "pack.json",
    path: "$.version",
    message: "MAJOR.MINOR.PATCH",
  },
  {
    name: "version as number",
    change: pack((p) => (p.version = 1)),
    file: "pack.json",
    path: "$.version",
    message: "must be text, not number 1",
  },
  {
    name: "licence not allowed",
    change: pack((p) => (p.license = "GPL-3.0-only")),
    file: "pack.json",
    path: "$.license",
    message: "must be one of MIT, Apache-2.0",
  },
  {
    name: "font licence on effects",
    change: pack((p) => (p.license = "OFL-1.1")),
    file: "pack.json",
    path: "$.license",
    message: "fonts only",
  },
  {
    name: "CC-BY without attribution",
    change: pack((p) => (p.license = "CC-BY-4.0")),
    file: "pack.json",
    path: "$.attribution",
    message: "is required with CC-BY-4.0",
  },
  {
    name: "unknown field",
    change: pack((p) => (p.licence = "MIT")),
    file: "pack.json",
    path: "$",
    message: 'unknown field "licence"',
  },
  {
    name: "author url not https",
    change: pack((p) => (p.author.url = "http://x.example")),
    file: "pack.json",
    path: "$.author.url",
    message: "https://",
  },
  {
    name: "bad renderly range",
    change: pack((p) => (p.requires.renderly = "newest")),
    file: "pack.json",
    path: "$.requires.renderly",
    message: "not a version comparator",
  },
  {
    name: "unknown AI input",
    change: pack((p) => (p.requires.inputs = ["telepathy"])),
    file: "pack.json",
    path: "$.requires.inputs[0]",
    message: "must be one of",
  },
  {
    name: "no items",
    change: pack((p) => (p.items = [])),
    file: "pack.json",
    path: "$.items",
    message: "at least one item",
  },
  {
    name: "unknown item type",
    change: pack((p) => (p.items[0].type = "font")),
    file: "pack.json",
    path: "$.items[0].type",
    message:
      "must be one of effect, transition, filter, animation, curve, sticker, adjustment, textAnimation, captionStyle, generator",
  },
  {
    name: "item file missing",
    change: remove("e/effect.json"),
    file: "pack.json",
    path: "$.items[0].path",
    message: 'names the item file "e/effect.json", which is missing',
  },
  {
    name: "item path wrong case",
    change: pack((p) => (p.items[0].path = "e/Effect.json")),
    file: "pack.json",
    path: "$.items[0].path",
    message: "paths are case-sensitive",
  },
  {
    name: "item path leaves the pack",
    change: pack((p) => (p.items[0].path = "../effect.json")),
    file: "pack.json",
    path: "$.items[0].path",
    message: "outside the pack",
  },
  {
    name: "item path is a URL",
    change: pack((p) => (p.items[0].path = "https://x.example/e.json")),
    file: "pack.json",
    path: "$.items[0].path",
    message: "relative path",
  },
  {
    name: "item listed twice",
    change: pack((p) => p.items.push({ type: "effect", path: "e/effect.json" })),
    file: "pack.json",
    path: "$.items[11].path",
    message: "a second time",
  },
  // ---- animation presets (S3.10) ----
  {
    name: "animation of an unknown kind",
    change: animation((a) => (a.kind = "loop")),
    file: "a/pop.json",
    path: "$.kind",
    message: 'must be one of "in", "out", "combo"',
  },
  {
    name: "animation with no properties",
    change: animation((a) => (a.keys = {})),
    file: "a/pop.json",
    path: "$.keys",
    message: "must animate at least one property",
  },
  {
    name: "animation of an unknown property",
    change: animation((a) => (a.keys.blur = [{ t: 0, v: 1 }])),
    file: "a/pop.json",
    path: "$.keys",
    message: 'unknown field "blur"',
  },
  {
    name: "animation keys out of order",
    change: animation(
      (a) =>
        (a.keys.opacity = [
          { t: 0.5, v: 0 },
          { t: 0.2, v: 0.5 },
          { t: 1, v: 1 },
        ]),
    ),
    file: "a/pop.json",
    path: "$.keys.opacity[1].t",
    message: "must come after the key before it",
  },
  {
    name: "animation key past its span",
    change: animation((a) => (a.keys.opacity[1].t = 1.5)),
    file: "a/pop.json",
    path: "$.keys.opacity[1].t",
    message: "must be at most 1",
  },
  {
    name: "animation opacity above 1",
    change: animation((a) => (a.keys.opacity[0].v = 2)),
    file: "a/pop.json",
    path: "$.keys.opacity[0].v",
    message: "must be at most 1",
  },
  {
    name: "animation position not a pair",
    change: animation(
      (a) =>
        (a.keys.position = [
          { t: 0, v: 0.5 },
          { t: 1, v: [0, 0] },
        ]),
    ),
    file: "a/pop.json",
    path: "$.keys.position[0].v",
    message: "must be a list",
  },
  {
    name: "animation with an unknown easing",
    change: animation((a) => (a.keys.opacity[0].ease = "bounce")),
    file: "a/pop.json",
    path: "$.keys.opacity[0].ease",
    message: "is not any of the allowed shapes",
  },
  {
    name: "combo with a duration",
    change: animation((a) => (a.kind = "combo")),
    file: "a/pop.json",
    path: "$.duration",
    message: 'applies to "in" and "out" presets only',
  },
  // ---- curve presets ----
  {
    name: "speed curve without points",
    change: curve((c) => delete c.points),
    file: "c/ramp.json",
    path: "$.points",
    message: "is required for a speed curve",
  },
  {
    name: "speed curve not starting at 0",
    change: curve((c) => (c.points[0].x = 0.1)),
    file: "c/ramp.json",
    path: "$.points[0].x",
    message: "must be 0",
  },
  {
    name: "speed curve not ending at 1",
    change: curve((c) => (c.points[1].x = 0.9)),
    file: "c/ramp.json",
    path: "$.points[1].x",
    message: "must be 1",
  },
  {
    name: "speed curve points out of order",
    change: curve((c) => c.points.splice(1, 0, { x: 0.6, v: 2 }, { x: 0.4, v: 2 })),
    file: "c/ramp.json",
    path: "$.points[2].x",
    message: "must be after the point before it",
  },
  {
    name: "speed too fast",
    change: curve((c) => (c.points[1].v = 20)),
    file: "c/ramp.json",
    path: "$.points[1].v",
    message: "must be at most 10",
  },
  {
    name: "easing without a bezier",
    change: curve((c) => ((c.kind = "easing"), delete c.points)),
    file: "c/ramp.json",
    path: "$.bezier",
    message: "is required for an easing",
  },
  {
    name: "easing with points",
    change: curve((c) => ((c.kind = "easing"), (c.bezier = [0.4, 0, 0.2, 1]))),
    file: "c/ramp.json",
    path: "$.points",
    message: "is for speed curves",
  },
  {
    name: "easing x outside 0..1",
    change: curve((c) => ((c.kind = "easing"), delete c.points, (c.bezier = [1.4, 0, 0.2, 1]))),
    file: "c/ramp.json",
    path: "$.bezier[0]",
    message: "must be at most 1",
  },
  // ---- stickers ----
  {
    name: "sticker of an unknown kind",
    change: sticker((s) => (s.kind = "video")),
    file: "s/star.json",
    path: "$.kind",
    message: 'must be one of "image", "animated", "lottie"',
  },
  {
    name: "sticker file missing",
    change: remove("s/star.png"),
    file: "s/star.json",
    path: "$.file",
    message: 'names the sticker file "s/star.png", which is missing',
  },
  {
    name: "sticker file of the wrong type for its kind",
    change: sticker((s) => (s.file = "star.gif")),
    file: "s/star.json",
    path: "$.file",
    message: 'must be a ".png", ".jpg" or ".webp" file for a sticker of kind "image"',
  },
  {
    name: "sticker file that is not a picture",
    change: text("s/star.png", "not a picture"),
    file: "s/star.png",
    path: "",
    message: "is not a PNG, JPEG, GIF or WebP picture",
  },
  {
    name: "sticker file named for another type",
    change: (f) => (sticker((s) => (s.file = "star.webp"))(f), (f["s/star.webp"] = png(4, 4))),
    file: "s/star.webp",
    path: "",
    message: 'is a PNG picture, but its name ends in ".webp"',
  },
  {
    name: "animated sticker that is a still PNG",
    change: sticker((s) => (s.kind = "animated")),
    file: "s/star.png",
    path: "",
    message: "is a still PNG",
  },
  {
    name: "sticker lasting no time",
    change: sticker((s) => (s.duration = 0)),
    file: "s/star.json",
    path: "$.duration",
    message: "must be at least 0.05",
  },
  {
    name: "Lottie sticker that is not a .json file",
    change: lottieSticker((s) => (s.file = "spin.png")),
    file: "s/spin.json",
    path: "$.file",
    message: 'must be a ".json" (Lottie) file',
  },
  {
    name: "Lottie that is not JSON",
    change: text("s/spin.lottie.json", "{ nope"),
    file: "s/spin.lottie.json",
    path: "",
    message: "is not valid JSON",
  },
  {
    name: "Lottie without a frame rate",
    change: lottie((l) => delete l.fr),
    file: "s/spin.lottie.json",
    path: "$.fr",
    message: "must be a frame rate",
  },
  {
    name: "Lottie ending before it starts",
    change: lottie((l) => (l.op = 0)),
    file: "s/spin.lottie.json",
    path: "$.op",
    message: "must come after ip",
  },
  {
    name: "Lottie with images",
    change: lottie((l) => (l.assets = [{ id: "a", p: "x.png" }])),
    file: "s/spin.lottie.json",
    path: "$.assets",
    message: "precompositions or images",
  },
  {
    name: "Lottie text layer",
    change: lottie((l) => (l.layers[0].ty = 5)),
    file: "s/spin.lottie.json",
    path: "$.layers[0].ty",
    message: "layer type that is not supported (5)",
  },
  {
    name: "Lottie mask",
    change: lottie((l) => (l.layers[0].hasMask = true)),
    file: "s/spin.lottie.json",
    path: "$.layers[0].hasMask",
    message: "uses masks",
  },
  {
    name: "Lottie track matte",
    change: lottie((l) => (l.layers[0].tt = 1)),
    file: "s/spin.lottie.json",
    path: "$.layers[0].tt",
    message: "uses track mattes",
  },
  {
    name: "Lottie gradient fill",
    change: lottie((l) => (l.layers[0].shapes[0].it[1].ty = "gf")),
    file: "s/spin.lottie.json",
    path: "$.layers[0].shapes[0].it[1].ty",
    message: 'uses gradient fills ("gf")',
  },
  {
    name: "Lottie trim paths",
    change: lottie((l) => l.layers[0].shapes.push({ ty: "tm" })),
    file: "s/spin.lottie.json",
    path: "$.layers[0].shapes[1].ty",
    message: "uses trim paths",
  },
  {
    name: "Lottie colour out of range",
    change: lottie((l) => (l.layers[0].shapes[0].it[1].c.k = [255, 0, 0])),
    file: "s/spin.lottie.json",
    path: "$.layers[0].shapes[0].it[1].c.k",
    message: "must be a colour [r, g, b] from 0 to 1",
  },
  {
    name: "Lottie keyframes out of order",
    change: lottie((l) => (l.layers[0].ks.r.k[1].t = -5)),
    file: "s/spin.lottie.json",
    path: "$.layers[0].ks.r.k[1].t",
    message: "must not come before the keyframe before it",
  },
  {
    name: "Lottie parent that is not there",
    change: lottie((l) => (l.layers[0].parent = 9)),
    file: "s/spin.lottie.json",
    path: "$.layers[0].parent",
    message: "names no layer",
  },
  {
    name: "Lottie parent loop",
    change: lottie((l) => (l.layers[0].parent = 1)),
    file: "s/spin.lottie.json",
    path: "$.layers[0].parent",
    message: "makes a loop of parents",
  },
  {
    name: "Lottie time stretch",
    change: lottie((l) => (l.layers[0].sr = 2)),
    file: "s/spin.lottie.json",
    path: "$.layers[0].sr",
    message: "stretches time",
  },
  // ---- caption styles (S4.8) ----
  {
    name: "caption style with a misspelt field",
    change: captionStyle((k) => (k.placment = { anchor: "top" })),
    file: "k/karaoke.json",
    path: "$",
    message: "placment",
  },
  {
    name: "caption base style with a misspelt field",
    change: captionStyle((k) => (k.base.colour = "#ffffff")),
    file: "k/karaoke.json",
    path: "$.base",
    message: "colour",
  },
  {
    name: "caption base of size 0",
    change: captionStyle((k) => (k.base.size = 0)),
    file: "k/karaoke.json",
    path: "$.base.size",
    message: "must be more than 0: the captions would not show",
  },
  {
    name: "caption emphasis with a line field",
    change: captionStyle((k) => (k.emphasis.align = "left")),
    file: "k/karaoke.json",
    path: "$.emphasis",
    message: "align",
  },
  {
    name: "caption colour in capitals",
    change: captionStyle((k) => (k.emphasis.fill.color = "#FF5A36")),
    file: "k/karaoke.json",
    path: "$.emphasis.fill.color",
    message: "must be a colour like",
  },
  {
    name: "caption fill gradient with one stop",
    change: captionStyle((k) => (k.base.fill.stops = [{ at: 0, color: "#ffffff" }])),
    file: "k/karaoke.json",
    path: "$.base.fill.stops",
    message: "2",
  },
  {
    name: "caption word animator of an unknown unit",
    change: wordAnimator((a) => (a.unit = "line")),
    file: "k/karaoke.json",
    path: "$.words[0].unit",
    message: 'must be one of "word", "character"',
  },
  {
    name: "caption word animator of an unknown selection",
    change: wordAnimator((a) => (a.select = "next")),
    file: "k/karaoke.json",
    path: "$.words[0].select",
    message: 'must be one of "all", "active", "spoken", "upcoming", "notActive"',
  },
  {
    name: "caption word animator of an unknown drive",
    change: wordAnimator((a) => (a.drive = "page")),
    file: "k/karaoke.json",
    path: "$.words[0].drive",
    message: 'must be one of "word", "enter"',
  },
  {
    name: "caption enter drive too short",
    change: captionStyle((k) => (k.words[1].duration = 0.01)),
    file: "k/karaoke.json",
    path: "$.words[1].duration",
    message: "0.02",
  },
  {
    name: "caption word animator animating nothing",
    change: wordAnimator((a) => (a.properties = {})),
    file: "k/karaoke.json",
    path: "$.words[0].properties",
    message: "must animate at least one property",
  },
  {
    name: "caption word keys out of order",
    change: wordAnimator((a) => {
      a.properties.fill[0].t = 0.8;
      a.properties.fill[1].t = 0.5;
    }),
    file: "k/karaoke.json",
    path: "$.words[0].properties.fill[1].t",
    message: "must not come before the key before it",
  },
  {
    name: "too many caption word animators",
    change: captionStyle((k) => (k.words = Array.from({ length: 17 }, () => k.words[0]))),
    file: "k/karaoke.json",
    path: "$.words",
    message: "must have at most 16 animators",
  },
  {
    name: "caption page animation without animators",
    change: captionStyle((k) => (k.pageIn.animators = [])),
    file: "k/karaoke.json",
    path: "$.pageIn.animators",
    message: "must have at least one animator",
  },
  {
    name: "caption page animation without a duration",
    change: captionStyle((k) => delete k.pageOut.duration),
    file: "k/karaoke.json",
    path: "$.pageOut.duration",
    message: "required",
  },
  {
    name: "caption page keys out of order",
    change: captionStyle((k) => {
      k.pageOut.animators[0].properties.position[0].t = 0.6;
      k.pageOut.animators[0].properties.position[1].t = 0.4;
    }),
    file: "k/karaoke.json",
    path: "$.pageOut.animators[0].properties.position[1].t",
    message: "must not come before the key before it",
  },
  {
    name: "caption page animator range backwards",
    change: captionStyle((k) => (k.pageIn.animators[0].start = 1)),
    file: "k/karaoke.json",
    path: "$.pageIn.animators[0].end",
    message: "must be after `start`",
  },
  {
    name: "caption placement past the middle",
    change: captionStyle((k) => (k.placement.margin = 0.5)),
    file: "k/karaoke.json",
    path: "$.placement.margin",
    message: "0.45",
  },
  {
    name: "caption placement of an unknown anchor",
    change: captionStyle((k) => (k.placement.anchor = "center")),
    file: "k/karaoke.json",
    path: "$.placement.anchor",
    message: 'must be one of "bottom", "middle", "top"',
  },
  {
    name: "caption style showing lines",
    change: captionStyle((k) => (k.show = "line")),
    file: "k/karaoke.json",
    path: "$.show",
    message: 'must be one of "page", "word"',
  },
  // ---- text animations (S4.5) ----
  {
    name: "text animation of an unknown kind",
    change: textAnimation((x) => (x.kind = "combo")),
    file: "x/rise.json",
    path: "$.kind",
    message: 'must be one of "in", "out", "loop"',
  },
  {
    name: "text animation without animators",
    change: textAnimation((x) => (x.animators = [])),
    file: "x/rise.json",
    path: "$.animators",
    message: "must have at least one animator",
  },
  {
    name: "text animation running too long",
    change: textAnimation((x) => (x.duration = 60)),
    file: "x/rise.json",
    path: "$.duration",
    message: "must be at most 30",
  },
  {
    name: "animator of an unknown unit",
    change: animator((a) => (a.unit = "sentence")),
    file: "x/rise.json",
    path: "$.animators[0].unit",
    message: 'must be one of "character", "word", "line", "all"',
  },
  {
    name: "animator of an unknown order",
    change: animator((a) => (a.order = "sideways")),
    file: "x/rise.json",
    path: "$.animators[0].order",
    message: "must be one of",
  },
  {
    name: "animator with no properties",
    change: animator((a) => (a.properties = {})),
    file: "x/rise.json",
    path: "$.animators[0].properties",
    message: "must animate at least one property",
  },
  {
    name: "animator of an unknown property",
    change: animator((a) => (a.properties.glow = [{ t: 0, v: 1 }])),
    file: "x/rise.json",
    path: "$.animators[0].properties",
    message: 'unknown field "glow"',
  },
  {
    name: "animator range ending before it starts",
    change: animator((a) => ((a.start = 0.8), (a.end = 0.2))),
    file: "x/rise.json",
    path: "$.animators[0].end",
    message: "must be after `start`",
  },
  {
    name: "animator spread above 1",
    change: animator((a) => (a.spread = 2)),
    file: "x/rise.json",
    path: "$.animators[0].spread",
    message: "must be at most 1",
  },
  {
    name: "animator seed not a whole number",
    change: animator((a) => ((a.order = "random"), (a.seed = 1.5))),
    file: "x/rise.json",
    path: "$.animators[0].seed",
    message: "whole number",
  },
  {
    name: "animator keys out of order",
    change: animator(
      (a) =>
        (a.properties.opacity = [
          { t: 0.6, v: 0 },
          { t: 0.3, v: 0.5 },
          { t: 1, v: 1 },
        ]),
    ),
    file: "x/rise.json",
    path: "$.animators[0].properties.opacity[1].t",
    message: "must not come before the key before it",
  },
  {
    name: "animator opacity above 1",
    change: animator((a) => (a.properties.opacity[0].v = 1.5)),
    file: "x/rise.json",
    path: "$.animators[0].properties.opacity[0].v",
    message: "must be at most 1",
  },
  {
    name: "animator colour not in #rrggbb form",
    change: animator((a) => (a.properties.fill[0].v = "gold")),
    file: "x/rise.json",
    path: "$.animators[0].properties.fill[0].v",
    message: "must be a colour",
  },
  {
    name: "animator position not a pair",
    change: animator((a) => (a.properties.position[1].v = 0)),
    file: "x/rise.json",
    path: "$.animators[0].properties.position[1].v",
    message: "must be a list",
  },
  {
    name: "animator with an unknown easing",
    change: animator((a) => (a.properties.position[0].ease = "bounce")),
    file: "x/rise.json",
    path: "$.animators[0].properties.position[0].ease",
    message: "is not any of the allowed shapes",
  },
  {
    name: "animator key past its unit's progress",
    change: animator((a) => (a.properties.opacity[1].t = 2)),
    file: "x/rise.json",
    path: "$.animators[0].properties.opacity[1].t",
    message: "must be at most 1",
  },
  // ---- adjustment presets ----
  {
    name: "adjustment with an unknown field",
    change: adjustment((a) => (a.values.hue = 0.2)),
    file: "d/warm.json",
    path: "$.values",
    message: 'unknown field "hue"',
  },
  {
    name: "adjustment value out of range",
    change: adjustment((a) => (a.values.grain = -0.5)),
    file: "d/warm.json",
    path: "$.values.grain",
    message: "must be at least 0",
  },
  {
    name: "adjustment with no values",
    change: adjustment((a) => (a.values = {})),
    file: "d/warm.json",
    path: "$.values",
    message: "must set at least one value",
  },
  // ---- items in general ----
  {
    name: "repeated item id",
    change: transition((t) => (t.id = "glow")),
    file: "t/transition.json",
    path: "$.id",
    message: 'repeats the id "glow" of e/effect.json',
  },
  {
    name: "item id with spaces",
    change: effect((e) => (e.id = "my glow")),
    file: "e/effect.json",
    path: "$.id",
    message: "lowercase words joined by dashes",
  },
  {
    name: "item not JSON",
    change: text("e/effect.json", "[1,"),
    file: "e/effect.json",
    path: "",
    message: "is not valid JSON",
  },
  {
    name: "item unknown field",
    change: effect((e) => (e.colour = 1)),
    file: "e/effect.json",
    path: "$",
    message: 'unknown field "colour"',
  },
  {
    name: "missing preview file",
    change: effect((e) => (e.preview = "preview.webm")),
    file: "e/effect.json",
    path: "$.preview",
    message: 'names the preview "e/preview.webm", which is missing',
  },
  {
    name: "preview of the wrong type",
    change: effect((e) => (e.preview = "preview.gif")),
    file: "e/effect.json",
    path: "$.preview",
    message: '".webm" or ".mp4"',
  },
  {
    name: "item CC-BY without attribution",
    change: effect((e) => (e.license = "CC-BY-4.0")),
    file: "e/effect.json",
    path: "$.attribution",
    message: "is required with CC-BY-4.0",
  },
  {
    name: "wrong shader language",
    change: effect((e) => (e.shader = "wgsl")),
    file: "e/effect.json",
    path: "$.shader",
    message: 'must be "glsl300es"',
  },
  {
    name: "unknown slot",
    change: effect((e) => (e.slot = "mask")),
    file: "e/effect.json",
    path: "$.slot",
    message: "must be one of",
  },
  // ---- parameters ----
  {
    name: "unknown param type",
    change: param(0, (p) => (p.type = "slider")),
    file: "e/effect.json",
    path: "$.params[0].type",
    message: "must be one of range, toggle, select",
  },
  {
    name: "range default above max",
    change: param(0, (p) => (p.default = 2)),
    file: "e/effect.json",
    path: "$.params[0].default",
    message: "must be within min and max (0 to 1)",
  },
  {
    name: "range min above max",
    change: param(0, (p) => (p.min = 5)),
    file: "e/effect.json",
    path: "$.params[0].max",
    message: "must be greater than min (5)",
  },
  {
    name: "range missing default",
    change: param(0, (p) => delete p.default),
    file: "e/effect.json",
    path: "$.params[0].default",
    message: "is required",
  },
  {
    name: "param default typo",
    change: param(0, (p) => ((p.defualt = p.default), delete p.default)),
    file: "e/effect.json",
    path: "$.params[0]",
    message: 'unknown field "defualt"',
  },
  {
    name: "repeated param key",
    change: param(1, (p) => (p.key = "intensity")),
    file: "e/effect.json",
    path: "$.params[1].key",
    message: 'repeats the key "intensity" of params[0]',
  },
  {
    name: "custom key without label",
    change: param(1, (p) => (p.key = "wobble")),
    file: "e/effect.json",
    path: "$.params[1]",
    message: '"wobble" is not in the parameter vocabulary, so it needs a "label"',
  },
  {
    name: "reserved key",
    change: addParam({ key: "time", type: "range", min: 0, max: 1, default: 0, label: "Time" }),
    file: "e/effect.json",
    path: "$.params[2].key",
    message: "reserved",
  },
  {
    name: "key not camelCase",
    change: param(1, (p) => (p.key = "Spread_1")),
    file: "e/effect.json",
    path: "$.params[1].key",
    message: "camelCase",
  },
  {
    name: "vocabulary key of the wrong type",
    change: addParam({ key: "color", type: "range", min: 0, max: 1, default: 0 }),
    file: "e/effect.json",
    path: "$.params[2].type",
    message: 'must be color for the vocabulary key "color"',
  },
  {
    name: "select default not an option",
    change: addParam({
      key: "mode",
      type: "select",
      options: [
        { value: "a", label: "A" },
        { value: "b", label: "B" },
      ],
      default: "c",
    }),
    file: "e/effect.json",
    path: "$.params[2].default",
    message: "must be one of the option values (a, b)",
  },
  {
    name: "select repeated option",
    change: addParam({
      key: "mode",
      type: "select",
      options: [
        { value: "a", label: "A" },
        { value: "a", label: "B" },
      ],
      default: "a",
    }),
    file: "e/effect.json",
    path: "$.params[2].options[1].value",
    message: 'repeats "a"',
  },
  {
    name: "select with one option",
    change: addParam({
      key: "mode",
      type: "select",
      options: [{ value: "a", label: "A" }],
      default: "a",
    }),
    file: "e/effect.json",
    path: "$.params[2].options",
    message: "at least two options",
  },
  {
    name: "toggle default not boolean",
    change: addParam({ key: "invert", type: "toggle", default: 1 }),
    file: "e/effect.json",
    path: "$.params[2].default",
    message: "must be true or false, not number 1",
  },
  {
    name: "colour not hex",
    change: addParam({ key: "color", type: "color", default: "orange" }),
    file: "e/effect.json",
    path: "$.params[2].default",
    message: "must be a colour",
  },
  {
    name: "colour alpha without alpha",
    change: addParam({ key: "color", type: "color", default: "#ff880080" }),
    file: "e/effect.json",
    path: "$.params[2].default",
    message: '"alpha": true',
  },
  {
    name: "point too far off the frame",
    change: addParam({ key: "center", type: "point", default: [0.5, 9] }),
    file: "e/effect.json",
    path: "$.params[2].default[1]",
    message: "must be within -4 and 4",
  },
  {
    name: "angle outside its range",
    change: addParam({ key: "angle", type: "angle", default: 200, min: -180, max: 180 }),
    file: "e/effect.json",
    path: "$.params[2].default",
    message: "must be within -180 and 180 degrees",
  },
  {
    name: "curve not starting at 0",
    change: addParam({
      key: "curve",
      type: "curve",
      default: [
        [0.1, 0],
        [1, 1],
      ],
    }),
    file: "e/effect.json",
    path: "$.params[2].default[0][0]",
    message: "must be 0",
  },
  {
    name: "curve x not increasing",
    change: addParam({
      key: "curve",
      type: "curve",
      default: [
        [0, 0],
        [0.6, 0.5],
        [0.4, 0.7],
        [1, 1],
      ],
    }),
    file: "e/effect.json",
    path: "$.params[2].default[2][0]",
    message: "greater than the previous point",
  },
  {
    name: "curve y out of range",
    change: addParam({
      key: "curve",
      type: "curve",
      default: [
        [0, 0],
        [1, 2],
      ],
    }),
    file: "e/effect.json",
    path: "$.params[2].default[1][1]",
    message: "must be within 0 and 1",
  },
  {
    name: "gradient stops out of order",
    change: addParam({
      key: "gradient",
      type: "gradient",
      default: [
        { at: 0.5, color: "#000000" },
        { at: 0.2, color: "#ffffff" },
      ],
    }),
    file: "e/effect.json",
    path: "$.params[2].default[1].at",
    message: "must not be less than the previous",
  },
  {
    name: "gradient with one stop",
    change: addParam({ key: "gradient", type: "gradient", default: [{ at: 0, color: "#000000" }] }),
    file: "e/effect.json",
    path: "$.params[2].default",
    message: "at least two stops",
  },
  {
    name: "image default missing",
    change: addParam({ key: "image", type: "image", default: "paper.png" }),
    file: "e/effect.json",
    path: "$.params[2].default",
    message: 'names the image "e/paper.png", which is missing',
  },
  {
    name: "label too long",
    change: param(1, (p) => (p.label = "x".repeat(61))),
    file: "e/effect.json",
    path: "$.params[1].label",
    message: "at most 60 characters",
  },
  {
    name: "bad label locale",
    change: param(1, (p) => (p.labels = { German: "Streuung" })),
    file: "e/effect.json",
    path: "$.params[1].labels.German",
    message: "locale",
  },
  // ---- uniforms and expressions ----
  {
    name: "uniform name without u_",
    change: effect((e) => (e.uniforms = { amount: "1.0" })),
    file: "e/effect.json",
    path: "$.uniforms.amount",
    message: '"u_" then a letter',
  },
  {
    name: "uniform shadows a host input",
    change: effect((e) => (e.uniforms.u_time = "1.0")),
    file: "e/effect.json",
    path: "$.uniforms.u_time",
    message: "is a host input",
  },
  {
    name: "expression with an unknown variable",
    change: effect((e) => (e.uniforms.u_amount = "intensty * 2.0")),
    file: "e/effect.json",
    path: "$.uniforms.u_amount",
    message: /Unknown name 'intensty'.*at character 1/,
  },
  {
    name: "expression with an unknown function",
    change: effect((e) => (e.uniforms.u_amount = "spread * noise(1.0)")),
    file: "e/effect.json",
    path: "$.uniforms.u_amount",
    message: /Unknown function 'noise'.*at character 10/,
  },
  {
    name: "expression unbalanced",
    change: effect((e) => (e.uniforms.u_amount = "pow(intensity, 2.0")),
    file: "e/effect.json",
    path: "$.uniforms.u_amount",
    message: "Expected ',' or ')' in the call to 'pow'",
  },
  {
    name: "expression empty",
    change: effect((e) => (e.uniforms.u_amount = "")),
    file: "e/effect.json",
    path: "$.uniforms.u_amount",
    message: "must not be empty",
  },
  {
    name: "expression too long",
    change: effect((e) => (e.uniforms.u_amount = `intensity${" + 1.0".repeat(400)}`)),
    file: "e/effect.json",
    path: "$.uniforms.u_amount",
    message: "characters; an expression may have at most",
  },
  {
    name: "expression reads a colour",
    change: effect(
      (e) => (
        e.params.push({ key: "color", type: "color", default: "#ffffff" }),
        (e.uniforms.u_amount = "color * 2.0")
      ),
    ),
    file: "e/effect.json",
    path: "$.uniforms.u_amount",
    message: "Unknown name 'color'",
  },
  {
    name: "effect expression reads progress",
    change: effect((e) => (e.uniforms.u_amount = "progress")),
    file: "e/effect.json",
    path: "$.uniforms.u_amount",
    message: "Unknown name 'progress'",
  },
  {
    name: "bloom expression broken",
    change: effect((e) => (e.bloom = "intensity *")),
    file: "e/effect.json",
    path: "$.bloom",
    message: "The expression ends too early",
  },
  {
    name: "bloom above 1",
    change: effect((e) => (e.bloom = 1.5)),
    file: "e/effect.json",
    path: "$.bloom",
    message: "must be at most 1",
  },
  {
    name: "pass uniform repeats an item uniform",
    change: effect((e) => (e.passes[0].uniforms = { u_amount: "1.0" })),
    file: "e/effect.json",
    path: "$.passes[0].uniforms.u_amount",
    message: "already one of the item's uniforms",
  },
  // ---- targets and passes ----
  {
    name: "no passes",
    change: effect((e) => (e.passes = [])),
    file: "e/effect.json",
    path: "$.passes",
    message: "at least one pass",
  },
  {
    name: "target named out",
    change: effect((e) => e.targets.push({ name: "out" })),
    file: "e/effect.json",
    path: "$.targets[1].name",
    message: "host name",
  },
  {
    name: "target named like a host picture",
    change: effect((e) => e.targets.push({ name: "source" })),
    file: "e/effect.json",
    path: "$.targets[1].name",
    message: "host name",
  },
  {
    name: "repeated target",
    change: effect((e) => e.targets.push({ name: "half" })),
    file: "e/effect.json",
    path: "$.targets[1].name",
    message: 'repeats the target "half"',
  },
  {
    name: "target scale too small",
    change: effect((e) => (e.targets[0].scale = 0.01)),
    file: "e/effect.json",
    path: "$.targets[0].scale",
    message: "must be at least 0.0625",
  },
  {
    name: "pass writes an unknown target",
    change: effect((e) => (e.passes[0].target = "quarter")),
    file: "e/effect.json",
    path: "$.passes[0].target",
    message: '"quarter" is not "out" or one of the item\'s targets',
  },
  {
    name: "pass reads an unknown picture",
    change: effect((e) => e.passes[1].inputs.push("depth")),
    file: "e/effect.json",
    path: "$.passes[1].inputs[2]",
    message: '"depth" is not a picture this effect has',
  },
  {
    name: "effect pass reads from",
    change: effect((e) => (e.passes[0].inputs = ["from"])),
    file: "e/effect.json",
    path: "$.passes[0].inputs[0]",
    message: '"from" is not a picture this effect has',
  },
  {
    name: "pass reads a target before it is written",
    change: effect((e) => (e.passes[0].inputs = ["source", "half"])),
    file: "e/effect.json",
    path: "$.passes[0].inputs[1]",
    message: "which this pass writes",
  },
  {
    name: "pass reads a later target",
    change: effect(
      (e) => (
        e.targets.push({ name: "later" }),
        e.passes[0].inputs.push("later"),
        e.passes.splice(1, 0, { frag: "a.frag", inputs: ["source"], target: "later" })
      ),
    ),
    file: "e/effect.json",
    path: "$.passes[0].inputs[1]",
    message: 'reads "later" before any pass writes it',
  },
  {
    name: "pass lists an input twice",
    change: effect((e) => e.passes[1].inputs.push("source")),
    file: "e/effect.json",
    path: "$.passes[1].inputs[2]",
    message: 'lists "source" twice',
  },
  {
    name: "last pass not out",
    change: effect((e) => (e.passes[1].target = "half")),
    file: "e/effect.json",
    path: "$.passes[1].target",
    message: 'must be "out"',
  },
  {
    name: "frag file missing",
    change: remove("e/b.frag"),
    file: "e/effect.json",
    path: "$.passes[1].frag",
    message: 'names the shader "e/b.frag", which is missing',
  },
  {
    name: "frag not .frag",
    change: effect((e) => (e.passes[0].frag = "a.glsl")),
    file: "e/effect.json",
    path: "$.passes[0].frag",
    message: 'must end in ".frag"',
  },
  {
    name: "AI input not in requires",
    change: effect((e) => (e.inputs = ["personMask"])),
    file: "e/effect.json",
    path: "$.inputs[0]",
    message: "requires.inputs does not list",
  },
  // ---- shader text ----
  {
    name: "shader with #version",
    change: text(
      "e/a.frag",
      "#version 300 es\nvoid main() { o_color = texture(u_source, v_uv); }\n",
    ),
    file: "e/a.frag",
    path: "",
    line: 1,
    message: "#version",
  },
  {
    name: "shader declares a uniform",
    change: text(
      "e/a.frag",
      "void main() { o_color = texture(u_source, v_uv); }\nuniform float u_x;\n",
    ),
    file: "e/a.frag",
    path: "",
    line: 2,
    message: "must not declare uniforms",
  },
  {
    name: "shader declares an output",
    change: text("e/a.frag", "out vec4 color;\nvoid main() { color = texture(u_source, v_uv); }\n"),
    file: "e/a.frag",
    path: "",
    line: 1,
    message: "must not declare inputs or outputs",
  },
  {
    name: "shader is GLSL ES 1.00",
    change: text("e/a.frag", "void main() {\n  gl_FragColor = texture2D(u_source, v_uv);\n}\n"),
    file: "e/a.frag",
    path: "",
    line: 2,
    message: "GLSL ES 1.00",
  },
  {
    name: "shader without main",
    change: text("e/a.frag", "vec4 f() { return texture(u_source, v_uv); }\n"),
    file: "e/a.frag",
    path: "",
    message: "must define void main()",
  },
  {
    name: "shader reads an unknown parameter",
    change: text(
      "e/b.frag",
      "void main() {\n  o_color = texture(u_source, v_uv) * p_strength;\n}\n",
    ),
    file: "e/b.frag",
    path: "",
    line: 2,
    message: '"p_strength" is not a parameter',
  },
  {
    name: "shader reads an unknown prelude name",
    change: text("e/a.frag", "void main() { o_color = rl_glow(u_source, v_uv); }\n"),
    file: "e/a.frag",
    path: "",
    message: '"rl_glow" is not in the shader prelude',
  },
  {
    name: "shader reads an unknown host name",
    change: text("e/a.frag", "void main() { o_color = texture(u_source, v_uv) * u_strength; }\n"),
    file: "e/a.frag",
    path: "",
    message: '"u_strength" is neither a host input',
  },
  {
    name: "effect shader reads progress",
    change: text("e/a.frag", "void main() { o_color = texture(u_source, v_uv) * u_progress; }\n"),
    file: "e/a.frag",
    path: "",
    message: '"u_progress" is neither a host input for an effect',
  },
  {
    name: "shader samples a picture its pass does not list",
    change: text("e/a.frag", "void main() { o_color = texture(t_half, v_uv); }\n"),
    file: "e/a.frag",
    path: "",
    message: 'does not list "half" in its inputs',
  },
  {
    name: "shader defines a prelude name",
    change: text(
      "e/a.frag",
      "float rl_luma(vec3 c) { return c.g; }\nvoid main() { o_color = texture(u_source, v_uv); }\n",
    ),
    file: "e/a.frag",
    path: "",
    line: 1,
    message: 'must not define "rl_luma"',
  },
  {
    name: "shader with #extension",
    change: text(
      "e/a.frag",
      "#extension GL_OES_foo : enable\nvoid main() { o_color = texture(u_source, v_uv); }\n",
    ),
    file: "e/a.frag",
    path: "",
    line: 1,
    message: "#extension",
  },
  {
    name: "shader too large",
    change: text(
      "e/a.frag",
      `void main() { o_color = texture(u_source, v_uv); }\n${"// x\n".repeat(20000)}`,
    ),
    file: "e/a.frag",
    path: "",
    message: "at most 65536 are allowed",
  },
  // ---- generators ----
  {
    name: "generator pass reads source",
    change: generator((g) => (g.passes[0].inputs = ["source"])),
    file: "g/generator.json",
    path: "$.passes[0].inputs[0]",
    message: '"source" is not a picture this generator has (it has: none)',
  },
  {
    name: "generator shader reads u_source",
    change: text("g/g.frag", "void main() {\n  o_color = texture(u_source, v_uv);\n}\n"),
    file: "g/g.frag",
    path: "",
    message: '"u_source" is neither a host input for a generator',
  },
  {
    name: "generator uniform reads progress",
    change: generator((g) => (g.uniforms.u_phase = "progress")),
    file: "g/generator.json",
    path: "$.uniforms.u_phase",
    message: "progress",
  },
  {
    name: "generator with an AI input",
    change: (files) => {
      pack((p) => (p.requires.inputs = ["depth"]))(files);
      generator((g) => (g.inputs = ["depth"]))(files);
    },
    file: "g/generator.json",
    path: "$.inputs",
    message: "must be empty for a generator",
  },
  {
    name: "generator with a slot",
    change: generator((g) => (g.slot = "grade")),
    file: "g/generator.json",
    path: "$",
    message: "slot",
  },
  {
    name: "generator duration 0",
    change: generator((g) => (g.duration = 0)),
    file: "g/generator.json",
    path: "$.duration",
    message: "0.05",
  },

  // ---- transitions ----
  {
    name: "transition without duration",
    change: transition((t) => delete t.defaultDuration),
    file: "t/transition.json",
    path: "$.defaultDuration",
    message: "is required",
  },
  {
    name: "transition duration too long",
    change: transition((t) => (t.defaultDuration = 30)),
    file: "t/transition.json",
    path: "$.defaultDuration",
    message: "must be at most 10",
  },
  {
    name: "transition without overlap",
    change: transition((t) => delete t.overlap),
    file: "t/transition.json",
    path: "$.overlap",
    message: "is required",
  },
  {
    name: "transition unknown easing",
    change: transition((t) => (t.easing = "bounce")),
    file: "t/transition.json",
    path: "$.easing",
    message: "is not any of the allowed shapes",
  },
  {
    name: "transition reads source",
    change: transition((t) => (t.passes[0].inputs = ["source"])),
    file: "t/transition.json",
    path: "$.passes[0].inputs[0]",
    message: '"source" is not a picture this transition has (it has: from, to)',
  },
  {
    name: "transition shader reads u_source",
    change: text("t/t.frag", "void main() { o_color = texture(u_source, v_uv); }\n"),
    file: "t/t.frag",
    path: "",
    message: '"u_source" is neither a host input for a transition',
  },
  // ---- filters ----
  {
    name: "filter LUT missing",
    change: remove("f/look.cube"),
    file: "f/filter.json",
    path: "$.lut",
    message: 'names the LUT "f/look.cube", which is missing',
  },
  {
    name: "filter LUT of another kind",
    change: filter((f) => (f.lut = "look.3dl")),
    file: "f/filter.json",
    path: "$.lut",
    message: '".cube" or ".png"',
  },
  {
    name: "filter intensity above 1",
    change: filter((f) => (f.intensity = 2)),
    file: "f/filter.json",
    path: "$.intensity",
    message: "must be at most 1",
  },
  {
    name: "filter with shader fields",
    change: filter((f) => (f.passes = [])),
    file: "f/filter.json",
    path: "$",
    message: 'unknown field "passes"',
  },
  {
    name: "1D cube",
    change: text("f/look.cube", "LUT_1D_SIZE 2\n0 0 0\n1 1 1\n"),
    file: "f/look.cube",
    path: "",
    line: 1,
    message: "1D LUT",
  },
  {
    name: "cube short of rows",
    change: text("f/look.cube", CUBE2.split("\n").slice(0, 6).join("\n")),
    file: "f/look.cube",
    path: "",
    message: "has 5 rows; a size 2 LUT has 8",
  },
  {
    name: "cube with a bad row",
    change: text("f/look.cube", CUBE2.replace("1 1 0", "1 one 0")),
    file: "f/look.cube",
    path: "",
    line: 5,
    message: "three numbers",
  },
  {
    name: "cube with another domain",
    change: text("f/look.cube", `DOMAIN_MAX 2 2 2\n${CUBE2}`),
    file: "f/look.cube",
    path: "",
    line: 1,
    message: "DOMAIN_MAX must be 1 1 1",
  },
  {
    name: "PNG LUT without layout",
    change: (f) => (filter((x) => (x.lut = "look.png"))(f), (f["f/look.png"] = png(64, 8))),
    file: "f/filter.json",
    path: "$.lutLayout",
    message: "is required for a PNG LUT",
  },
  {
    name: "PNG LUT of the wrong size",
    change: (f) => (
      filter((x) => ((x.lut = "look.png"), (x.lutLayout = "strip")))(f),
      (f["f/look.png"] = png(60, 8))
    ),
    file: "f/look.png",
    path: "",
    message: "is 60×8; a strip LUT",
  },
  {
    name: "PNG LUT that is not a PNG",
    change: (f) => (
      filter((x) => ((x.lut = "look.png"), (x.lutLayout = "hald")))(f),
      (f["f/look.png"] = "not a png at all, really not")
    ),
    file: "f/look.png",
    path: "",
    message: "is not a PNG image",
  },
  {
    name: "layout on a cube LUT",
    change: filter((f) => (f.lutLayout = "hald")),
    file: "f/filter.json",
    path: "$.lutLayout",
    message: "applies to PNG LUTs only",
  },
];

/** The first 24 bytes of a PNG of the given size (all the validator reads). */
function png(width: number, height: number): Uint8Array {
  const out = new Uint8Array(33);
  out.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const view = new DataView(out.buffer);
  view.setUint32(16, width);
  view.setUint32(20, height);
  return out;
}

function errors(issues: PackIssue[]): PackIssue[] {
  return issues.filter((i) => i.severity === "error");
}

describe("validatePack", () => {
  it("accepts the base pack of the table", async () => {
    const result = await loadPackFromFiles(basePack());
    expect(result.issues).toEqual([]);
    expect(result.ok).toBe(true);
  });

  it.each(INVALID)("refuses: $name", async ({ change, file, path, message, line }) => {
    const files = basePack();
    change(files);
    const result = await loadPackFromFiles(files);
    expect(result.ok).toBe(false);
    const found = errors(result.issues);
    const match = found.find(
      (i) =>
        i.file === file &&
        i.path === path &&
        (typeof message === "string" ? i.message.includes(message) : message.test(i.message)) &&
        (line === undefined || i.line === line),
    );
    expect(
      match,
      `expected ${file} ${path} "${String(message)}"; got ${JSON.stringify(found, null, 2)}`,
    ).toBeDefined();
  });

  it("reports every problem it finds, not only the first", async () => {
    const files = basePack();
    param(0, (p) => (p.default = 5))(files);
    transition((t) => (t.defaultDuration = 0))(files);
    text("f/look.cube", "nonsense")(files);
    const result = await loadPackFromFiles(files);
    const where = errors(result.issues).map((i) => `${i.file} ${i.path}`);
    expect(where).toEqual(
      expect.arrayContaining([
        "e/effect.json $.params[0].default",
        "t/transition.json $.defaultDuration",
        "f/look.cube ",
      ]),
    );
  });

  it("checks requires.renderly against the running version", async () => {
    const files = basePack();
    pack((p) => (p.requires.renderly = ">=2.0"))(files);
    const result = await loadPackFromFiles(files, { renderlyVersion: "1.4.0" });
    expect(errors(result.issues)).toEqual([
      expect.objectContaining({
        file: "pack.json",
        path: "$.requires.renderly",
        message: "asks for Renderly >=2.0; this is 1.4.0",
      }),
    ]);
    expect((await loadPackFromFiles(files, { renderlyVersion: "2.1.0" })).ok).toBe(true);
  });

  it("allows builtin ids for the app's own packs", async () => {
    const files = basePack();
    pack((p) => (p.id = "builtin.color"))(files);
    expect((await loadPackFromFiles(files, { allowBuiltin: true })).ok).toBe(true);
  });

  it("warns about text animations that do not end as the text was set", async () => {
    const files = basePack();
    textAnimation((x) => {
      x.animators[0].properties.opacity[1].v = 0.5;
      x.animators[0].seed = 3;
    })(files);
    let result = await loadPackFromFiles(files);
    expect(result.ok).toBe(true);
    expect(result.issues.map((i) => [i.severity, i.path])).toEqual([
      ["warning", "$.animators[0].seed"],
      ["warning", "$.animators[0].properties.opacity[1]"],
    ]);
    const loop = basePack();
    textAnimation((x) => {
      x.kind = "loop";
      x.animators[0].properties = {
        position: [
          { t: 0, v: [0, 0] },
          { t: 0.5, v: [0, -0.3] },
          { t: 1, v: [0, 0] },
        ],
        rotation: [
          { t: 0, v: 0 },
          { t: 1, v: 10 },
        ],
      };
    })(loop);
    result = await loadPackFromFiles(loop);
    expect(result.issues.map((i) => [i.severity, i.path])).toEqual([
      ["warning", "$.animators[0].properties.rotation"],
    ]);
  });

  it("warns about caption styles that do less than they say", async () => {
    const files = basePack();
    captionStyle((k) => {
      k.words[0].duration = 0.5;
      k.words[1].select = "spoken";
      k.show = "word";
      k.emphasis = {};
      k.pageIn.animators[0].properties.opacity[1].v = 0.5;
      k.pageOut.animators[0].properties.position[0] = { t: 0, v: [0, 0.2] };
    })(files);
    let result = await loadPackFromFiles(files);
    expect(result.ok).toBe(true);
    expect(result.issues.map((i) => [i.severity, i.path, i.message])).toEqual([
      ["warning", "$.emphasis", expect.stringContaining("changes nothing")],
      ["warning", "$.words[0].duration", 'only times an "enter" drive'],
      ["warning", "$.words[1].select", "selects nothing when one word shows at a time"],
      ["warning", "$.pageIn.animators[0].properties.opacity[1]", expect.stringContaining("t 1")],
      ["warning", "$.pageOut.animators[0].properties.position[0]", expect.stringContaining("t 0")],
    ]);
    // An "active" selection of characters on an "enter" drive is fine.
    const active = basePack();
    captionStyle((k) => Object.assign(k.words[1], { unit: "character", select: "active" }))(active);
    result = await loadPackFromFiles(active);
    expect(result.issues).toEqual([]);
    // A style that sets nothing is the default one.
    const empty = basePack();
    captionStyle((k) => {
      for (const field of ["base", "emphasis", "words", "pageIn", "pageOut", "placement"])
        Reflect.deleteProperty(k, field);
    })(empty);
    result = await loadPackFromFiles(empty);
    expect(result.ok).toBe(true);
    expect(result.issues.map((i) => [i.severity, i.path, i.message])).toEqual([
      ["warning", "$", expect.stringContaining("is the default caption style")],
    ]);
  });

  it("gives a caption style's defaults in seconds and fractions", async () => {
    const files = basePack();
    captionStyle((k) => {
      delete k.words[0].drive;
      delete k.placement.side;
      delete k.show;
    })(files);
    const result = await loadPackFromFiles(files);
    expect(result.ok).toBe(true);
    const item = result.ok ? result.pack.items.find((i) => i.type === "captionStyle") : undefined;
    expect(item?.type === "captionStyle" && item.def).toMatchObject({
      words: [
        { unit: "character", select: "all", emphasis: "any", drive: "word", duration: 0.3 },
        {},
      ],
      placement: { anchor: "bottom", margin: 0.12, side: "center", sideMargin: 0.1, maxWidth: 0.8 },
      show: "page",
      base: { strokes: [{ color: "#000000", width: 6, join: "round", position: "outside" }] },
    });
  });

  it("warns about declared AI inputs no item reads and targets never written", async () => {
    const files = basePack();
    pack((p) => (p.requires.inputs = ["depth"]))(files);
    effect((e) => e.targets.push({ name: "spare" }))(files);
    const result = await loadPackFromFiles(files);
    expect(result.ok).toBe(true);
    expect(result.issues.map((i) => [i.severity, i.file, i.path])).toEqual([
      ["warning", "e/effect.json", "$.targets[1]"],
      ["warning", "pack.json", "$.requires.inputs"],
    ]);
  });

  it("accepts AI inputs, ping-pong targets and every parameter type", async () => {
    const files = basePack();
    pack((p) => (p.requires.inputs = ["personMask"]))(files);
    effect((e) => {
      e.inputs = ["personMask"];
      e.targets.push({ name: "trail", pingPong: true, scale: 0.25 });
      e.passes.splice(
        1,
        0,
        { frag: "c.frag", inputs: ["source"], target: "trail" },
        {
          frag: "c.frag",
          inputs: ["trail", "personMask"],
          target: "trail",
          uniforms: { u_step: "2.0" },
        },
      );
      e.params.push(
        { key: "invert", type: "toggle", default: false },
        {
          key: "mode",
          type: "select",
          options: [
            { value: "soft", label: "Soft" },
            { value: "hard", label: "Hard" },
          ],
          default: "hard",
        },
        { key: "color", type: "color", default: "#FF8800" },
        { key: "secondaryColor", type: "color", default: "#00000080", alpha: true },
        { key: "center", type: "point", default: [0.5, -0.2] },
        { key: "angle", type: "angle", default: 45 },
        {
          key: "curve",
          type: "curve",
          default: [
            [0, 0],
            [0.5, 0.8],
            [1, 1],
          ],
          interpolation: "linear",
        },
        {
          key: "gradient",
          type: "gradient",
          default: [
            { at: 0, color: "#000000" },
            { at: 0.5, color: "#ff0000" },
            { at: 0.5, color: "#00ff00" },
            { at: 1, color: "#ffffff" },
          ],
        },
        { key: "image", type: "image", default: "paper.png" },
        {
          key: "paperTone",
          type: "range",
          min: -1,
          max: 1,
          default: 0,
          label: "Paper tone",
          unit: "%",
        },
      );
      e.uniforms.u_shape = "mix(1.0, 2.0, invert) + mode * angle / 360.0";
    })(files);
    files["e/paper.png"] = png(16, 16);
    files["e/c.frag"] =
      "// reads the trail it writes (ping-pong)\nvoid main() {\n  vec4 m = texture(u_personMask, v_uv);\n  o_color = texture(t_trail, v_uv) * m.r * u_step;\n}\n";
    // The first pass reading "trail" has to come after one that wrote it: c.frag's first use reads
    // only the source, so give it its own shader.
    files["e/c0.frag"] = "void main() { o_color = texture(u_source, v_uv); }\n";
    effect((e) => (e.passes[1].frag = "c0.frag"))(files);
    const result = await loadPackFromFiles(files);
    expect(errors(result.issues)).toEqual([]);
    expect(result.ok).toBe(true);
  });

  it("returns compiled expressions and shader sources for the runtime", async () => {
    const result = await loadPackFromFiles(basePack());
    if (!result.ok) throw new Error("invalid");
    const glow = result.pack.items[0]!;
    if (glow.type !== "effect") throw new Error("not an effect");
    expect(glow.compiled.passFiles).toEqual(["e/a.frag", "e/b.frag"]);
    expect(Object.keys(glow.compiled.shaders)).toEqual(["e/a.frag", "e/b.frag"]);
    const amount = glow.compiled.uniforms["u_amount"]!;
    expect(
      evaluateExpression(amount, {
        intensity: 0.5,
        spread: 4,
        time: 0,
        frame: 0,
        width: 1920,
        height: 1080,
      }),
    ).toBe(1);
    const look = result.pack.items[2]!;
    expect(look.type === "filter" && look.lutFile).toBe("f/look.cube");
  });
});

describe("example packs in docs/packs/examples", () => {
  const examples = readdirSync(EXAMPLES);

  it("has one example per item type", async () => {
    const types = new Set<string>();
    for (const name of examples) {
      const result = await loadPackFromFiles(readFolder(join(EXAMPLES, name)));
      if (result.ok) for (const item of result.pack.items) types.add(item.type);
    }
    expect([...types].sort()).toEqual(["effect", "filter", "transition"]);
  });

  it.each(examples)("%s loads from a folder, from files and from an archive", async (name) => {
    const folder = join(EXAMPLES, name);
    const fromFolder = await loadPackFromDirectory(folderHandle(folder));
    expect(fromFolder.issues).toEqual([]);
    expect(fromFolder.ok).toBe(true);

    const files = readFolder(folder);
    const fromFiles = await loadPackFromFiles(files);
    expect(fromFiles.issues).toEqual([]);

    // Deflated, under a top folder, as a zip tool makes it; and stored at the root.
    const deflated = writeZip(
      Object.entries(files).map(([path, data]) => ({ name: `${name}/${path}`, data })),
    );
    const fromZip = await loadPackFromArchive(new Blob([deflated as Uint8Array<ArrayBuffer>]));
    expect(fromZip.issues).toEqual([]);
    expect(fromZip.ok).toBe(true);
    const stored = writeZip(
      Object.entries(files).map(([path, data]) => ({ name: path, data, method: 0 })),
    );
    expect((await loadPackFromArchive(stored)).ok).toBe(true);

    if (fromFolder.ok && fromZip.ok)
      expect(fromZip.pack.manifest).toEqual(fromFolder.pack.manifest);
  });
});
