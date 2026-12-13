// The declarative pack runtime (S3.2), its pure half: from a validated effect item to a program
// the GPU runtime (effect-runtime.ts) runs, and from a clip's stored parameter values and timeline
// time to every uniform value. No GPU here, so all of it is unit-tested.
//
// What the host gives every pass (docs/packs/format.md, "Host inputs"): the picture (`u_source`),
// the time since the clip started in seconds (`u_time`) and in frames of the sequence (`u_frame`),
// the output size, a seed fixed for this use of the item and a random value for this frame. Time
// steps by whole frames of the sequence: the effect at any moment is the one of the frame it falls
// in, so preview (which refreshes between frames) shows exactly what export renders, and frame N
// is the same however it was reached (the determinism rule, AGENTS rule 4).

import {
  flicksPerFrame,
  FLICKS_PER_SECOND,
  transitionClock,
  type EffectUse,
  type Rate,
  type TransitionUse,
  type TransitionWindow,
} from "@renderly/core";
import {
  bakeCurve,
  bakeGradient,
  colorToRgba,
  EXPRESSION_TYPES,
  evaluateExpression,
  expressionHostVariables,
  expressionValue,
  fileMapSource,
  fragmentSource,
  hostDeclarations,
  loadPackFromFiles,
  packContentHash,
  parseExpression,
  paramDefault,
  paramValueSchema,
  PASS_OUTPUT,
  PASS_VARYING,
  pointToUv,
  PRELUDE,
  random01,
  SLOTS,
  type AiInput,
  type EffectItem,
  type GeneratorItem,
  type Expr,
  type LoadedPack,
  type Param,
  type ParamValue,
  type ShaderKind,
  type Slot,
  type Target,
  type TransitionItem,
} from "@renderly/packs";

/**
 * A pack effect, transition or generator as the engine is given it: plain data, so it crosses to
 * the render and export workers. It comes from a pack the validator accepted (`LoadedItem` of type
 * "effect", or "transition" or "generator" with that `kind`).
 */
export interface EffectItemData {
  /** "transition" (S3.3) or "generator" (S12.1) for such an item; an effect when left out. */
  kind?: ShaderKind;
  pack: string;
  version: string;
  /** The pack's content hash (what the project pins). */
  hash: string;
  /** The item file, as the validator parsed it (defaults filled in). */
  item: EffectItem | TransitionItem | GeneratorItem;
  /** Each pass's shader file, from the pack root, in pass order. */
  passFiles: readonly string[];
  /** Shader sources by path from the pack root. */
  shaders: Readonly<Record<string, string>>;
  /**
   * The images in the item's folder (and below it), by path from the item file: what an image
   * parameter's value names (S3.4). PNG, JPEG or WebP bytes.
   */
  images?: Readonly<Record<string, Uint8Array>>;
}

/** `pack/item@version`, as an effect use names its item (core `effectItemKey`). */
export const effectDataKey = (data: EffectItemData) =>
  `${data.pack}/${data.item.id}@${data.version}`;

export interface ProgramPass {
  /** The author's file (from the pack root), for messages. */
  file: string;
  /** The whole fragment shader: host declarations, the prelude, then the author's file. */
  source: string;
  /** The line of `source` the author's file starts on (1-based). */
  authorStartLine: number;
  inputs: readonly string[];
  target: string;
  /** This pass's shaped uniforms. */
  uniforms: Readonly<Record<string, Expr>>;
}

export interface EffectProgram {
  key: string;
  /** The pack's content hash the program was built from (absent for the app's own items). */
  hash?: string;
  /**
   * "transition": its passes read `u_from`, `u_to` and `u_progress` instead of `u_source`;
   * "generator": they read no picture.
   */
  kind: ShaderKind;
  name: string;
  slot: Slot;
  params: readonly Param[];
  targets: readonly Target[];
  passes: readonly ProgramPass[];
  /** The item's shaped uniforms. */
  uniforms: Readonly<Record<string, Expr>>;
  /** Bloom over the result, 0 to 1 (0: none), or an expression for it. */
  bloom: number | Expr;
  /** The AI inputs its passes read (S11.2): pictures the host binds as `u_<input>`. */
  aiInputs?: readonly AiInput[];
  /** The app's own items only: their passes read uniforms the host works out (builtin-color.ts). */
  builtin?: true;
}

/** A shaped expression's variables: the parameters expressions can read, and the host values. */
function variablesOf(item: EffectItemData["item"], kind: ShaderKind): string[] {
  return [
    ...item.params.filter((p) => EXPRESSION_TYPES.includes(p.type)).map((p) => p.key),
    ...expressionHostVariables(kind),
  ];
}

/** An item's slot: an effect's own, "stylize" for a transition or a generator (which have none). */
const slotOf = (item: EffectItemData["item"]): Slot => ("slot" in item ? item.slot : "stylize");

function parseAll(
  uniforms: Readonly<Record<string, string>> | undefined,
  variables: readonly string[],
  where: string,
): Record<string, Expr> {
  const out: Record<string, Expr> = {};
  for (const [name, source] of Object.entries(uniforms ?? {})) {
    const parsed = parseExpression(source, variables);
    if (!parsed.ok) throw new Error(`${where} ${name}: ${parsed.error.message}`);
    out[name] = parsed.expr;
  }
  return out;
}

/** Builds the program for an effect item, or says why it cannot (a pack the validator refused). */
export function buildProgram(
  data: EffectItemData,
): { ok: true; program: EffectProgram } | { ok: false; message: string } {
  const item = data.item;
  const kind = data.kind ?? "effect";
  try {
    const variables = variablesOf(item, kind);
    const passes = item.passes.map((pass, index) => {
      const file = data.passFiles[index];
      const author = file === undefined ? undefined : data.shaders[file];
      if (file === undefined || author === undefined)
        throw new Error(`pass ${index + 1} has no shader`);
      const { source, authorStartLine } = fragmentSource(kind, item, index, author);
      return {
        file,
        source,
        authorStartLine,
        inputs: pass.inputs,
        target: pass.target,
        uniforms: parseAll(pass.uniforms, variables, `pass ${index + 1} uniform`),
      };
    });
    let bloom: number | Expr = 0;
    if (typeof item.bloom === "number") bloom = item.bloom;
    else if (typeof item.bloom === "string") {
      const parsed = parseExpression(item.bloom, variables);
      if (!parsed.ok) throw new Error(`bloom: ${parsed.error.message}`);
      bloom = parsed.expr;
    }
    return {
      ok: true,
      program: {
        key: effectDataKey(data),
        hash: data.hash,
        kind,
        name: item.name,
        slot: slotOf(item),
        params: item.params,
        targets: item.targets,
        passes,
        uniforms: parseAll(item.uniforms, variables, "uniform"),
        bloom,
        ...(item.inputs.length > 0 ? { aiInputs: item.inputs } : {}),
      },
    };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : String(error) };
  }
}

/**
 * The program an effect use may run (S3.5), or null: an item the renderer was never given (a
 * pack missing from the project folder, the cache and the store) and a program built from another
 * copy of the same version than the one the project pinned are both passed through: the clip is
 * drawn as without the effect, and its stored values are left alone.
 */
export function usableProgram(
  use: { hash?: string },
  program: EffectProgram | null,
): EffectProgram | null {
  if (!program) return null;
  if (use.hash && program.hash && use.hash !== program.hash) return null;
  return program;
}

/** Where a slot sits in a clip's stack (spec §7.2): filter, adjust, grade, stylize. */
export const slotRank = (slot: Slot) => SLOTS.indexOf(slot);

/** Sorts by slot; within a slot the given order (the user's) is kept. */
export function bySlot<T extends { slot: Slot }>(items: readonly T[]): T[] {
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => slotRank(a.item.slot) - slotRank(b.item.slot) || a.index - b.index)
    .map(({ item }) => item);
}

/** The frame of the sequence a clip time falls in, and that frame's time in seconds. */
export function effectClock(clipTime: number, rate: Rate): { frame: number; time: number } {
  const perFrame = flicksPerFrame(rate);
  const frame = Math.max(0, Math.floor(clipTime / perFrame));
  return { frame, time: (frame * perFrame) / FLICKS_PER_SECOND };
}

/** A colour's components (0 to 1, as colour keyframes hold them) as `#rrggbb` or `#rrggbbaa`. */
export function unitToHex(values: readonly number[]): string {
  const hex = (v: number) =>
    Math.round(Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0)) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${values
    .slice(0, values.length >= 4 ? 4 : 3)
    .map(hex)
    .join("")}`;
}

/** A parameter's value: the stored one when it fits the declaration, else the default. */
export function paramValue(param: Param, stored: unknown): ParamValue {
  if (stored === undefined) return paramDefault(param);
  // An animated colour evaluates to its components (core keeps colour keys as numbers).
  if (param.type === "color" && Array.isArray(stored) && stored.every((v) => typeof v === "number"))
    stored = unitToHex(param.alpha ? stored : stored.slice(0, 3));
  const parsed = paramValueSchema(param).safeParse(stored);
  return parsed.success ? parsed.data : paramDefault(param);
}

/** A uniform's value as the runtime binds it. */
export type UniformValue =
  | { kind: "float"; value: number }
  | { kind: "int"; value: number }
  | { kind: "uint"; value: number }
  | { kind: "bool"; value: boolean }
  | { kind: "vec2"; value: [number, number] }
  | { kind: "vec4"; value: [number, number, number, number] }
  /** A 256-texel texture: red only for a curve, RGBA for a gradient; `key` names its contents. */
  | { kind: "curve" | "gradient"; data: Float32Array; key: string }
  | { kind: "image"; ref: string };

export interface HostValues {
  frame: number;
  time: number;
  width: number;
  height: number;
  seed: number;
  /** Transitions only: the eased progress, 0 to 1. */
  progress?: number;
  /** The scale above the clip's own transform (core `outerScale`, decision 0043); 1 when left out. */
  layerScale?: number;
}

/** The host values a use of an effect has at a clip time, at an output size. */
export function hostValues(use: EffectUse, clipTime: number, width: number, height: number) {
  const { frame, time } = effectClock(clipTime, use.rate);
  return { frame, time, width, height, seed: use.seed >>> 0 };
}

/** The host values of a generator at its own time `time` (flicks), at an output size (S12.1). */
export function generatorHostValues(use: EffectUse, time: number, width: number, height: number) {
  return {
    frame: effectClock(time, use.rate).frame,
    // Its own time as it is: the caller gives the time of a whole frame of the timeline, so at
    // another speed it moves in even steps.
    time: Math.max(0, time) / FLICKS_PER_SECOND,
    width,
    height,
    seed: use.seed >>> 0,
  };
}

/**
 * The host values of a transition at timeline time `t` in its window, at an output size: frames
 * and seconds since the window's start, and the eased progress (core `transitionClock`).
 */
export function transitionHostValues(
  window: Pick<TransitionWindow, "start" | "end">,
  use: TransitionUse,
  t: number,
  width: number,
  height: number,
): HostValues {
  const { frame, time, progress } = transitionClock(window, use, t);
  return { frame, time, width, height, seed: use.seed >>> 0, progress };
}

/** What a parameter's uniform `p_<key>` holds for a stored value (format.md, "Types"). */
export function paramUniformValue(param: Param, value: ParamValue): UniformValue {
  switch (param.type) {
    case "range":
      return { kind: "float", value: value as number };
    case "angle":
      return { kind: "float", value: ((value as number) * Math.PI) / 180 };
    case "toggle":
      return { kind: "bool", value: value as boolean };
    case "select":
      return { kind: "int", value: expressionValue(param, value) ?? 0 };
    case "color":
      return { kind: "vec4", value: colorToRgba(value as string) };
    case "point":
      return { kind: "vec2", value: pointToUv(value as [number, number]) };
    case "curve":
      return {
        kind: "curve",
        data: bakeCurve(value as [number, number][], param.interpolation ?? "smooth"),
        key: JSON.stringify([param.interpolation ?? "smooth", value]),
      };
    case "gradient":
      return {
        kind: "gradient",
        data: bakeGradient(value as { at: number; color: string }[]),
        key: JSON.stringify(value),
      };
    case "image":
      return { kind: "image", ref: value as string };
  }
}

/** The numbers the item's expressions read: parameters, then time, frame, width and height. */
export function expressionVariables(
  program: EffectProgram,
  values: Readonly<Record<string, ParamValue>>,
  host: HostValues,
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const param of program.params) {
    const number = expressionValue(param, values[param.key] ?? paramDefault(param));
    if (number !== undefined) out[param.key] = number;
  }
  out["time"] = host.time;
  out["frame"] = host.frame;
  out["width"] = host.width;
  out["height"] = host.height;
  if (program.kind === "transition") out["progress"] = host.progress ?? 0;
  return out;
}

/** The stored values of a use, each checked against its parameter (the default if it does not fit). */
export function resolvedParams(
  program: EffectProgram,
  stored: Readonly<Record<string, unknown>>,
): Record<string, ParamValue> {
  return Object.fromEntries(program.params.map((p) => [p.key, paramValue(p, stored[p.key])]));
}

/**
 * Every uniform of one pass except the pictures: host values, parameters and shaped uniforms (the
 * item's and the pass's). `targetSize` is the size of what the pass writes.
 */
export function passUniforms(
  program: EffectProgram,
  passIndex: number,
  values: Readonly<Record<string, ParamValue>>,
  host: HostValues,
  targetSize: [number, number],
): Record<string, UniformValue> {
  const out: Record<string, UniformValue> = {
    u_time: { kind: "float", value: host.time },
    u_frame: { kind: "int", value: host.frame },
    u_resolution: { kind: "vec2", value: [host.width, host.height] },
    u_seed: { kind: "uint", value: host.seed >>> 0 },
    u_random: { kind: "float", value: random01(host.seed >>> 0, host.frame >>> 0) },
    u_targetSize: { kind: "vec2", value: targetSize },
    u_layerScale: { kind: "float", value: host.layerScale ?? 1 },
  };
  if (program.kind === "transition")
    out["u_progress"] = { kind: "float", value: host.progress ?? 0 };
  for (const param of program.params)
    out[`p_${param.key}`] = paramUniformValue(param, values[param.key] ?? paramDefault(param));
  const variables = expressionVariables(program, values, host);
  const pass = program.passes[passIndex];
  for (const [name, expr] of Object.entries({ ...program.uniforms, ...pass?.uniforms }))
    out[name] = { kind: "float", value: evaluateExpression(expr, variables) };
  return out;
}

/** The bloom amount (0 to 1) of a use. */
export function bloomAmount(
  program: EffectProgram,
  values: Readonly<Record<string, ParamValue>>,
  host: HostValues,
): number {
  const raw =
    typeof program.bloom === "number"
      ? program.bloom
      : evaluateExpression(program.bloom, expressionVariables(program, values, host));
  return Math.min(1, Math.max(0, raw));
}

/**
 * The size of a render target at `scale` of the output (format.md: 1/16 to 1), at least a pixel.
 */
export function targetSize(width: number, height: number, scale = 1): [number, number] {
  return [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))];
}

/**
 * A compiler's log turned into messages about the author's file: "file line N: reason". Lines
 * before the author's file (the host's declarations and the prelude) are named as such, which
 * would be a bug in the host, not the pack.
 */
export function compileMessages(log: string, pass: ProgramPass): string[] {
  const messages: string[] = [];
  for (const raw of log.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const m = /^(?:ERROR|WARNING):\s*\d+:(\d+):\s*(.*)$/.exec(line);
    if (!m) {
      if (!/^\s*$/.test(line) && !/compilation terminated|errors? compiling/i.test(line))
        messages.push(`${pass.file}: ${line.replace(/^ERROR:\s*/, "")}`);
      continue;
    }
    const at = Number(m[1]);
    const reason = (m[2] ?? "").trim();
    const author = at - pass.authorStartLine + 1;
    messages.push(
      author >= 1
        ? `${pass.file} line ${author}: ${reason}`
        : `${pass.file} (host declarations, line ${at}): ${reason}`,
    );
  }
  return messages.length > 0 ? messages : [`${pass.file}: ${log.trim() || "does not compile"}`];
}

/**
 * The header of a pass for the app's own items: the same version line, varying, output, host
 * inputs and prelude a pack pass gets, then the item's own declarations.
 */
export function builtinPassSource(
  declarations: string,
  body: string,
): {
  source: string;
  authorStartLine: number;
} {
  const header = [
    "#version 300 es",
    "precision highp float;",
    "precision highp int;",
    "precision highp sampler2D;",
    `in vec2 ${PASS_VARYING};`,
    `layout(location = 0) out vec4 ${PASS_OUTPUT};`,
    hostDeclarations("effect"),
    PRELUDE.trimEnd(),
    declarations,
    "",
  ].join("\n");
  return { source: header + body, authorStartLine: header.split("\n").length };
}

/** A short hash of a shader's text (FNV-1a, 32 bits twice): the compile cache's key. */
export function sourceHash(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x050c5d1f;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ c, 0x01000193) ^ (h1 >>> 15);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, "0")}${(h2 >>> 0).toString(16).padStart(8, "0")}:${text.length}`;
}

/** The transition items of a pack the validator accepted, as the engine is given them. */
export function transitionItemsOf(pack: LoadedPack, hash: string): EffectItemData[] {
  return pack.items.flatMap((item) =>
    item.type === "transition"
      ? [
          {
            kind: "transition" as const,
            pack: pack.manifest.id,
            version: pack.manifest.version,
            hash,
            item: item.def,
            passFiles: item.compiled.passFiles,
            shaders: item.compiled.shaders,
          },
        ]
      : [],
  );
}

/**
 * Loads a pack from its files (validated, hashed) and returns its transition items, or the
 * problems. `builtin` allows the app's own `builtin.` namespace (its hash is then "": the app's
 * packs are not pinned).
 */
export async function loadTransitionPack(
  files: Readonly<Record<string, Uint8Array | string>>,
  options: { builtin?: boolean } = {},
): Promise<{ ok: true; items: EffectItemData[] } | { ok: false; problems: string[] }> {
  const result = await loadPackFromFiles(files, { allowBuiltin: options.builtin === true });
  if (!result.ok)
    return {
      ok: false,
      problems: result.issues
        .filter((i) => i.severity === "error")
        .map((i) => `${i.file}${i.line ? ` line ${i.line}` : ""} ${i.path}: ${i.message}`),
    };
  const hash = result.pack.manifest.id.startsWith("builtin.")
    ? ""
    : await packContentHash(fileMapSource(files));
  return { ok: true, items: transitionItemsOf(result.pack, hash) };
}

const IMAGE_FILE = /\.(png|jpe?g|webp)$/i;

/**
 * The effect and generator items of a pack the validator accepted, as the engine is given them. With the pack's
 * files, each item also carries the images in its folder (what image parameters choose from).
 */
export function effectItemsOf(
  pack: LoadedPack,
  hash: string,
  files?: Readonly<Record<string, Uint8Array | string>>,
): EffectItemData[] {
  return pack.items.flatMap((item) => {
    if (item.type !== "effect" && item.type !== "generator") return [];
    const images: Record<string, Uint8Array> = {};
    const prefix = item.dir ? `${item.dir}/` : "";
    for (const [path, bytes] of Object.entries(files ?? {}))
      if (IMAGE_FILE.test(path) && path.startsWith(prefix) && typeof bytes !== "string")
        images[path.slice(prefix.length)] = bytes;
    return [
      {
        ...(item.type === "generator" ? { kind: "generator" as const } : {}),
        pack: pack.manifest.id,
        version: pack.manifest.version,
        hash,
        item: item.def,
        passFiles: item.compiled.passFiles,
        shaders: item.compiled.shaders,
        ...(Object.keys(images).length > 0 ? { images } : {}),
      },
    ];
  });
}

/**
 * Loads a pack from its files (validated, hashed) and returns its effect items, or the problems
 * as "file path: reason" lines.
 */
export async function loadEffectPack(
  files: Readonly<Record<string, Uint8Array | string>>,
  /** The app's own packs (`builtin.*`) only. */
  options: { builtin?: boolean } = {},
): Promise<{ ok: true; items: EffectItemData[] } | { ok: false; problems: string[] }> {
  const result = await loadPackFromFiles(files, options.builtin ? { allowBuiltin: true } : {});
  if (!result.ok)
    return {
      ok: false,
      problems: result.issues
        .filter((i) => i.severity === "error")
        .map((i) => `${i.file}${i.line ? ` line ${i.line}` : ""} ${i.path}: ${i.message}`),
    };
  return {
    ok: true,
    items: effectItemsOf(result.pack, await packContentHash(fileMapSource(files)), files),
  };
}
