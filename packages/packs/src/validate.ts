// The pack validator: every rule of the format, with the file, the JSON path and the reason for
// each problem. The same code runs in the app (sideloading, Pack Studio), in the CLI and in the
// registry's CI, so they always agree.

import type { z } from "./zod";
// By path, not by name: the editor's Vite config bundles this file (apps/editor/packs/plugin.ts)
// and leaves packages named by name to Node, which cannot load extensionless TypeScript.
import { type Expr, MAX_EXPRESSION_LENGTH, parseExpression } from "../../expr/src/index";
import {
  aiInputUniform,
  expressionHostVariables,
  HOST_UNIFORMS,
  OUTPUT_TARGET,
  pictureInputs,
  RESERVED_KEYS,
  type ShaderKind,
} from "./host";
import { FONT_ONLY_LICENCES, requiresAttribution } from "./licences";
import { lottieProblems } from "./lottie";
import {
  type AdjustmentItem,
  type AnimationItem,
  type CaptionStyleItem,
  type CurveItem,
  type EffectItem,
  type FilterItem,
  type GeneratorItem,
  type StickerItem,
  type TextAnimationItem,
  itemSchemas,
  type ItemType,
  type PackManifest,
  packSchema,
  type ShaderItem,
  type TextAnimatorProperty,
  type TransitionItem,
} from "./manifest";
import { EXPRESSION_TYPES, type Param } from "./params";
import { checkShaderSource } from "./shader";
import type { PackSource } from "./source";
import { parseRange, parseVersion, satisfies } from "./version";
import { nth } from "./util";
import { ArchiveError } from "./zip";
import { isVocabularyKey, vocabularyTypes } from "./vocabulary";

export interface PackIssue {
  /** The file, from the pack root. */
  file: string;
  /** Where in the file: a JSON path such as `$.params[1].default`, or "" for the whole file. */
  path: string;
  /** What is wrong, as a phrase about the thing at `path` ("must be within 0 and 1"). */
  message: string;
  severity: "error" | "warning";
  /** For shader files: the line, from 1. */
  line?: number;
}

export interface ValidateOptions {
  /** Allows ids in the reserved `builtin.` namespace (the app's own packs). */
  allowBuiltin?: boolean;
  /** When given, `requires.renderly` must accept this version. */
  renderlyVersion?: string;
}

interface ItemBase {
  /** The item file, from the pack root. */
  path: string;
  /** The folder the item's own paths are relative to ("" for the root). */
  dir: string;
}

export interface CompiledShaderItem {
  /** Shaped uniforms of the item. */
  uniforms: Readonly<Record<string, Expr>>;
  /** Shaped uniforms of each pass (in pass order). */
  passUniforms: readonly Readonly<Record<string, Expr>>[];
  /** Each pass's shader file, from the pack root. */
  passFiles: readonly string[];
  /** Shader sources by path from the pack root. */
  shaders: Readonly<Record<string, string>>;
  bloom: number | Expr | undefined;
}

export type LoadedItem =
  | (ItemBase & { type: "effect"; def: EffectItem; compiled: CompiledShaderItem })
  | (ItemBase & { type: "transition"; def: TransitionItem; compiled: CompiledShaderItem })
  | (ItemBase & { type: "generator"; def: GeneratorItem; compiled: CompiledShaderItem })
  | (ItemBase & { type: "filter"; def: FilterItem; lutFile: string })
  | (ItemBase & { type: "animation"; def: AnimationItem })
  | (ItemBase & { type: "curve"; def: CurveItem })
  | (ItemBase & { type: "adjustment"; def: AdjustmentItem })
  | (ItemBase & { type: "textAnimation"; def: TextAnimationItem })
  | (ItemBase & { type: "captionStyle"; def: CaptionStyleItem })
  /** `file`: the sticker's picture, from the pack root. */
  | (ItemBase & { type: "sticker"; def: StickerItem; file: string });

export interface LoadedPack {
  manifest: PackManifest;
  items: LoadedItem[];
  /** Every file in the pack and its size. */
  files: ReadonlyMap<string, number>;
}

export type ValidateResult =
  { ok: true; pack: LoadedPack; issues: PackIssue[] } | { ok: false; issues: PackIssue[] };

export const LIMITS = {
  packBytes: 100 * 1024 * 1024,
  files: 2000,
  jsonBytes: 1024 * 1024,
  shaderBytes: 64 * 1024,
  lutBytes: 8 * 1024 * 1024,
  /** A sticker's picture or Lottie file. */
  stickerBytes: 8 * 1024 * 1024,
};

/** The file types each sticker kind takes. */
const STICKER_FILES = {
  image: { pattern: /\.(png|jpe?g|webp)$/i, words: '".png", ".jpg" or ".webp"' },
  animated: { pattern: /\.(png|gif|webp)$/i, words: '".png" (animated PNG), ".gif" or ".webp"' },
  lottie: { pattern: /\.json$/i, words: '".json" (Lottie)' },
} as const;

/** What a picture's first bytes say it is, or null. */
export function pictureType(head: Uint8Array): "png" | "jpeg" | "gif" | "webp" | null {
  const at = (i: number, ...bytes: number[]) => bytes.every((b, k) => head[i + k] === b);
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "png";
  if (at(0, 0xff, 0xd8, 0xff)) return "jpeg";
  if (at(0, 0x47, 0x49, 0x46, 0x38)) return "gif";
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return "webp";
  return null;
}

/** True when a PNG has an animation control chunk (acTL) before its image data: an APNG. */
export function isAnimatedPng(bytes: Uint8Array): boolean {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = 8; at + 8 <= bytes.byteLength;) {
    const length = view.getUint32(at);
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    if (type === "acTL") return true;
    if (type === "IDAT" || type === "IEND") return false;
    at += 12 + length;
  }
  return false;
}

/** What leaves a glyph as it was set, per text animator property (in words, for messages). */
const TEXT_NEUTRAL: Record<TextAnimatorProperty, string> = {
  position: "[0, 0]",
  scale: "1",
  rotation: "0",
  opacity: "1",
  fill: "a colour of alpha 00",
  stroke: "a colour of alpha 00",
  shadow: "a colour of alpha 00",
  box: "a colour of alpha 00",
  blur: "0",
};
function isTextNeutral(property: string, v: unknown): boolean {
  if (typeof v === "string") return v.length === 9 && v.endsWith("00");
  if (property === "scale")
    return v === 1 || (Array.isArray(v) && v.length === 2 && v[0] === 1 && v[1] === 1);
  if (property === "opacity") return v === 1;
  if (property === "position") return Array.isArray(v) && v[0] === 0 && v[1] === 0;
  return v === 0;
}

/** The neutral value of an animation preset's property (the clip as it is set). */
const NEUTRAL: Record<string, unknown> = { opacity: 1, scale: 1, position: [0, 0], rotation: 0 };
const isNeutral = (property: string, v: unknown) =>
  JSON.stringify(v) === JSON.stringify(NEUTRAL[property]) ||
  (property === "scale" && JSON.stringify(v) === "[1,1]");

const PREVIEW_TYPES = /\.(webm|mp4)$/i;
const IMAGE_TYPES = /\.(png|jpe?g|webp)$/i;

/** Formats a path as `$.a.b[2].c`. */
export function jsonPath(path: readonly PropertyKey[]): string {
  let out = "$";
  for (const part of path) {
    if (typeof part === "number") out += `[${part}]`;
    else if (typeof part === "string" && /^[A-Za-z_][A-Za-z0-9_]*$/.test(part)) out += `.${part}`;
    else out += `[${JSON.stringify(String(part))}]`;
  }
  return out;
}

/** Resolves `relative` against `dir` inside the pack, or null when it leaves the pack. */
export function resolvePath(dir: string, relative: string): string | null {
  if (relative.startsWith("/")) return null;
  const parts = dir === "" ? [] : dir.split("/");
  for (const part of relative.split("/")) {
    if (part === "" || part === ".") continue;
    if (part === "..") {
      if (parts.length === 0) return null;
      parts.pop();
    } else parts.push(part);
  }
  return parts.join("/");
}

function describe(value: unknown): string {
  if (value === undefined) return "nothing";
  if (value === null) return "null";
  if (Array.isArray(value)) return "a list";
  if (typeof value === "object") return "an object";
  if (typeof value === "string")
    return `the text ${JSON.stringify(value.length > 40 ? `${value.slice(0, 40)}…` : value)}`;
  return `${typeof value} ${String(value)}`;
}

const ARTICLE: Record<string, string> = {
  number: "a number",
  string: "text",
  boolean: "true or false",
  array: "a list",
  object: "an object",
  int: "a whole number",
  tuple: "a list",
  record: "an object",
};

/** Messages for Zod's own issues (the schemas' custom messages are kept as they are). */
const errorMap: z.core.$ZodErrorMap = (raw) => {
  const issue = raw as z.core.$ZodRawIssue & Record<string, unknown>;
  switch (issue.code) {
    case "invalid_type":
      if (issue.input === undefined) return "is required";
      return `must be ${ARTICLE[String(issue.expected)] ?? String(issue.expected)}, not ${describe(issue.input)}`;
    case "unrecognized_keys": {
      const keys = (issue["keys"] as string[]).map((k) => `"${k}"`).join(", ");
      return `has unknown field${(issue["keys"] as string[]).length > 1 ? "s" : ""} ${keys}`;
    }
    case "invalid_value": {
      const values = (issue["values"] as unknown[]).map((v) => JSON.stringify(v));
      return values.length === 1 ? `must be ${values[0]}` : `must be one of ${values.join(", ")}`;
    }
    case "too_small": {
      const min = issue["minimum"] as number;
      if (issue["origin"] === "array")
        return `must have at least ${min} entr${min === 1 ? "y" : "ies"}`;
      if (issue["origin"] === "string")
        return `must be at least ${min} character${min === 1 ? "" : "s"}`;
      return issue["inclusive"] === false
        ? `must be greater than ${min}`
        : `must be at least ${min}`;
    }
    case "too_big": {
      const max = issue["maximum"] as number;
      if (issue["origin"] === "array")
        return `must have at most ${max} entr${max === 1 ? "y" : "ies"}`;
      if (issue["origin"] === "string") return `must be at most ${max} characters`;
      return issue["inclusive"] === false ? `must be less than ${max}` : `must be at most ${max}`;
    }
    case "invalid_union":
      if (issue["note"] === "No matching discriminator") {
        return "has an unknown type";
      }
      return "is not any of the allowed shapes";
    case "invalid_format":
      return "has the wrong format";
    default:
      return undefined;
  }
};

class Collector {
  readonly issues: PackIssue[] = [];
  error(file: string, path: string, message: string, line?: number): void {
    this.issues.push({
      file,
      path,
      message,
      severity: "error",
      ...(line === undefined ? {} : { line }),
    });
  }
  warn(file: string, path: string, message: string): void {
    this.issues.push({ file, path, message, severity: "warning" });
  }
  get failed(): boolean {
    return this.issues.some((i) => i.severity === "error");
  }
}

function zodIssues(
  c: Collector,
  file: string,
  error: z.ZodError,
  base: readonly PropertyKey[] = [],
): void {
  for (const issue of error.issues) {
    let message = issue.message;
    // A discriminated union with an unknown "type": name the types the format has.
    if (issue.code === "invalid_union" && message === "has an unknown type") {
      const path = issue.path.at(-1) === "type" ? issue.path : [...issue.path, "type"];
      c.error(file, jsonPath([...base, ...path]), PARAM_TYPE_MESSAGE);
      continue;
    }
    // A record key that fails its pattern: the key's own message says why.
    if (issue.code === "invalid_key") message = issue.issues[0]?.message ?? message;
    if (message.startsWith("Invalid")) message = "is not valid";
    c.error(file, jsonPath([...base, ...issue.path]), message);
  }
}

const PARAM_TYPE_MESSAGE =
  "must be one of range, toggle, select, color, point, angle, curve, gradient, image";

/** Validates the pack a source holds and, when it is valid, returns it loaded. */
export async function validatePack(
  source: PackSource,
  options: ValidateOptions = {},
): Promise<ValidateResult> {
  const c = new Collector();
  const files = await source.files();
  const lowerCase = new Map([...files.keys()].map((f) => [f.toLowerCase(), f]));

  let total = 0;
  for (const size of files.values()) total += size;
  if (files.size > LIMITS.files)
    c.error("", "", `has ${files.size} files; a pack may have at most ${LIMITS.files}`);
  if (total > LIMITS.packBytes)
    c.error(
      "",
      "",
      `is ${(total / 1048576).toFixed(1)} MB; a pack may be at most ${LIMITS.packBytes / 1048576} MB`,
    );

  /** Checks that a referenced file exists; reports it against the referring file and path. */
  const exists = (
    file: string,
    path: string,
    target: string | null,
    what: string,
  ): target is string => {
    if (target === null) {
      c.error(file, path, `points outside the pack`);
      return false;
    }
    if (files.has(target)) return true;
    const near = lowerCase.get(target.toLowerCase());
    c.error(
      file,
      path,
      near
        ? `names ${what} "${target}", which is missing (there is "${near}": paths are case-sensitive)`
        : `names ${what} "${target}", which is missing`,
    );
    return false;
  };

  const readText = async (file: string, limit: number): Promise<string | null> => {
    const size = files.get(file) ?? 0;
    if (size > limit) {
      c.error(file, "", `is ${size} bytes; at most ${limit} are allowed`);
      return null;
    }
    try {
      return new TextDecoder("utf-8", { fatal: true })
        .decode(await source.read(file))
        .replace(/^\uFEFF/, "");
    } catch (error) {
      c.error(
        file,
        "",
        error instanceof TypeError
          ? "is not UTF-8 text"
          : error instanceof ArchiveError
            ? `cannot be read: the archive ${error.message}`
            : `cannot be read: ${String(error)}`,
      );
      return null;
    }
  };

  const readJson = async (file: string): Promise<{ ok: true; value: unknown } | { ok: false }> => {
    const text = await readText(file, LIMITS.jsonBytes);
    if (text === null) return { ok: false };
    try {
      return { ok: true, value: JSON.parse(text) };
    } catch (error) {
      c.error(file, "", `is not valid JSON: ${(error as Error).message}`);
      return { ok: false };
    }
  };

  // ---- pack.json ----
  if (!files.has("pack.json")) {
    c.error("pack.json", "", "is missing: the pack's root folder must hold pack.json");
    return { ok: false, issues: c.issues };
  }
  const raw = await readJson("pack.json");
  if (!raw.ok) return { ok: false, issues: c.issues };
  const parsed = packSchema.safeParse(raw.value, { error: errorMap, reportInput: true });
  if (!parsed.success) {
    zodIssues(c, "pack.json", parsed.error);
    return { ok: false, issues: c.issues };
  }
  const manifest = parsed.data;

  if (manifest.id.startsWith("builtin.") && !options.allowBuiltin)
    c.error(
      "pack.json",
      "$.id",
      'uses the "builtin." namespace, which is reserved for packs that ship with Renderly',
    );
  checkLicence(c, "pack.json", "$", manifest.license, manifest.attribution);
  if (manifest.requires.renderly !== undefined) {
    const range = parseRange(manifest.requires.renderly);
    if (!range.ok) c.error("pack.json", "$.requires.renderly", range.reason);
    else if (options.renderlyVersion !== undefined) {
      const version = parseVersion(options.renderlyVersion);
      if (version && !satisfies(version, range.range))
        c.error(
          "pack.json",
          "$.requires.renderly",
          `asks for Renderly ${manifest.requires.renderly}; this is ${options.renderlyVersion}`,
        );
    }
  }
  const requiredInputs = new Set<string>(manifest.requires.inputs);
  const usedInputs = new Set<string>();

  // ---- items ----
  const items: LoadedItem[] = [];
  const ids = new Map<string, string>();
  const itemPaths = new Set<string>();
  for (let i = 0; i < manifest.items.length; i++) {
    const ref = nth(manifest.items, i);
    const where = jsonPath(["items", i, "path"]);
    const file = resolvePath("", ref.path);
    if (file !== null && itemPaths.has(file)) {
      c.error("pack.json", where, `lists "${file}" a second time`);
      continue;
    }
    if (!exists("pack.json", where, file, "the item file")) continue;
    itemPaths.add(file);
    const item = await validateItem(ref.type, file);
    if (!item) continue;
    const other = ids.get(item.def.id);
    if (other !== undefined)
      c.error(item.path, "$.id", `repeats the id "${item.def.id}" of ${other}`);
    else ids.set(item.def.id, item.path);
    items.push(item);
  }
  for (const input of requiredInputs)
    if (!usedInputs.has(input))
      c.warn("pack.json", "$.requires.inputs", `lists "${input}", which no item reads`);

  if (c.failed) return { ok: false, issues: c.issues };
  return { ok: true, pack: { manifest, items, files }, issues: c.issues };

  async function validateItem(type: ItemType, file: string): Promise<LoadedItem | null> {
    const json = await readJson(file);
    if (!json.ok) return null;
    const result = itemSchemas[type].safeParse(json.value, { error: errorMap, reportInput: true });
    if (!result.success) {
      zodIssues(c, file, result.error);
      return null;
    }
    const dir = file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : "";
    const def = result.data;
    const before = c.issues.length;

    if (def.license !== undefined)
      checkLicence(c, file, "$", def.license, def.attribution ?? manifest.attribution);
    if (def.preview !== undefined) {
      if (!PREVIEW_TYPES.test(def.preview))
        c.error(file, "$.preview", 'must be a ".webm" or ".mp4" video');
      else exists(file, "$.preview", resolvePath(dir, def.preview), "the preview");
    }
    if (def.thumbnail !== undefined) {
      if (!IMAGE_TYPES.test(def.thumbnail))
        c.error(file, "$.thumbnail", 'must be a ".png", ".jpg" or ".webp" image');
      else exists(file, "$.thumbnail", resolvePath(dir, def.thumbnail), "the thumbnail");
    }

    const failed = () => c.issues.slice(before).some((x) => x.severity === "error");
    if (type === "animation") {
      checkAnimation(file, def as AnimationItem);
      return failed() ? null : { type, path: file, dir, def: def as AnimationItem };
    }
    if (type === "curve") {
      checkCurve(file, def as CurveItem);
      return failed() ? null : { type, path: file, dir, def: def as CurveItem };
    }
    if (type === "adjustment")
      return failed() ? null : { type, path: file, dir, def: def as AdjustmentItem };
    if (type === "textAnimation") {
      checkTextAnimation(file, def as TextAnimationItem);
      return failed() ? null : { type, path: file, dir, def: def as TextAnimationItem };
    }
    if (type === "captionStyle") {
      checkCaptionStyle(file, def as CaptionStyleItem, json.value);
      return failed() ? null : { type, path: file, dir, def: def as CaptionStyleItem };
    }
    if (type === "sticker") {
      const sticker = def as StickerItem;
      const picture = await checkSticker(file, dir, sticker);
      return failed() || picture === null
        ? null
        : { type, path: file, dir, def: sticker, file: picture };
    }

    if (type === "filter") {
      const filter = def as FilterItem;
      const lutFile = resolvePath(dir, filter.lut);
      if (exists(file, "$.lut", lutFile, "the LUT")) await checkLut(file, filter, lutFile);
      if (c.issues.slice(before).some((x) => x.severity === "error")) return null;
      return { type, path: file, dir, def: filter, lutFile: lutFile ?? "" };
    }

    const shaderItem = def as ShaderItem;
    const compiled = await checkShaderItem(type, file, dir, shaderItem);
    if (!compiled || c.issues.slice(before).some((x) => x.severity === "error")) return null;
    if (type === "generator")
      return { type, path: file, dir, def: shaderItem as GeneratorItem, compiled };
    return type === "effect"
      ? { type, path: file, dir, def: shaderItem as EffectItem, compiled }
      : { type: "transition", path: file, dir, def: shaderItem as TransitionItem, compiled };
  }

  async function checkShaderItem(
    kind: ShaderKind,
    file: string,
    dir: string,
    item: ShaderItem,
  ): Promise<CompiledShaderItem | null> {
    // Parameters.
    const keys = new Map<string, number>();
    item.params.forEach((p, i) => checkParam(file, p, i, keys));
    for (const [i, p] of item.params.entries()) {
      if (p.type === "image" && p.default !== undefined) {
        const at = jsonPath(["params", i, "default"]);
        if (!IMAGE_TYPES.test(p.default))
          c.error(file, at, 'must be a ".png", ".jpg" or ".webp" image');
        else exists(file, at, resolvePath(dir, p.default), "the image");
      }
    }

    // AI inputs.
    item.inputs.forEach((input, i) => {
      usedInputs.add(input);
      if (!requiredInputs.has(input))
        c.error(
          file,
          jsonPath(["inputs", i]),
          `reads "${input}", which pack.json's requires.inputs does not list`,
        );
    });

    // A generator has no picture for a model to look at.
    if (kind === "generator" && item.inputs.length > 0)
      c.error(file, "$.inputs", "must be empty for a generator: it has no picture to analyse");

    // Render targets.
    const pictures = new Set<string>([...pictureInputs(kind), ...item.inputs]);
    const targets = new Map(item.targets.map((t) => [t.name, t]));
    const seenTargets = new Set<string>();
    item.targets.forEach((t, i) => {
      const at = jsonPath(["targets", i, "name"]);
      if (seenTargets.has(t.name)) c.error(file, at, `repeats the target "${t.name}"`);
      seenTargets.add(t.name);
      if (t.name === OUTPUT_TARGET || Object.hasOwn(HOST_UNIFORMS, t.name) || pictures.has(t.name))
        c.error(file, at, `"${t.name}" is a host name and cannot name a render target`);
    });

    // Shaped uniforms and bloom.
    const variables = [
      ...item.params.filter((p) => EXPRESSION_TYPES.includes(p.type)).map((p) => p.key),
      ...expressionHostVariables(kind),
    ];
    const hostGlsl = new Set<string>([
      ...Object.values(HOST_UNIFORMS).map((u) => u.glsl),
      ...item.inputs.map(aiInputUniform),
      ...["u_personMask", "u_depth", "u_face", "u_pose"],
    ]);
    const compileUniforms = (
      map: Readonly<Record<string, string>> | undefined,
      base: readonly PropertyKey[],
      taken: ReadonlySet<string>,
    ): Record<string, Expr> => {
      const out: Record<string, Expr> = {};
      for (const [name, source] of Object.entries(map ?? {})) {
        const at = jsonPath([...base, name]);
        if (hostGlsl.has(name)) {
          c.error(file, at, `"${name}" is a host input; choose another name`);
          continue;
        }
        if (taken.has(name)) {
          c.error(file, at, `"${name}" is already one of the item's uniforms`);
          continue;
        }
        const expr = compile(file, at, source, variables);
        if (expr) out[name] = expr;
      }
      return out;
    };
    const uniforms = compileUniforms(item.uniforms, ["uniforms"], new Set());
    const itemUniformNames = new Set(Object.keys(item.uniforms ?? {}));
    let bloom: number | Expr | undefined;
    if (typeof item.bloom === "string")
      bloom = compile(file, "$.bloom", item.bloom, variables) ?? undefined;
    else bloom = item.bloom;

    // Passes.
    const written = new Set<string>();
    const passUniforms: Record<string, Expr>[] = [];
    const passFiles: string[] = [];
    const shaders: Record<string, string> = {};
    for (const [i, pass] of item.passes.entries()) {
      const base = ["passes", i] as const;
      passUniforms.push(compileUniforms(pass.uniforms, [...base, "uniforms"], itemUniformNames));
      const seen = new Set<string>();
      pass.inputs.forEach((input, k) => {
        const at = jsonPath([...base, "inputs", k]);
        if (seen.has(input)) c.error(file, at, `lists "${input}" twice`);
        seen.add(input);
        if (pictures.has(input)) return;
        const target = targets.get(input);
        if (!target) {
          const known = [...pictures, ...targets.keys()].join(", ") || "none";
          c.error(file, at, `"${input}" is not a picture this ${kind} has (it has: ${known})`);
        } else if (input === pass.target && !target.pingPong)
          c.error(
            file,
            at,
            `reads "${input}", which this pass writes; set "pingPong": true on the target to do that`,
          );
        else if (!written.has(input))
          c.error(file, at, `reads "${input}" before any pass writes it`);
      });
      if (pass.target !== OUTPUT_TARGET && !targets.has(pass.target))
        c.error(
          file,
          jsonPath([...base, "target"]),
          `"${pass.target}" is not "out" or one of the item's targets`,
        );
      written.add(pass.target);

      const frag = resolvePath(dir, pass.frag);
      passFiles.push(frag ?? "");
      if (!exists(file, jsonPath([...base, "frag"]), frag, "the shader")) continue;
      const text = shaders[frag] ?? (await readText(frag, LIMITS.shaderBytes));
      if (text === null) continue;
      shaders[frag] = text;
      for (const problem of checkShaderSource(kind, item, pass, text))
        c.error(frag, "", problem.message, problem.line);
    }
    const last = nth(item.passes, item.passes.length - 1);
    if (last.target !== OUTPUT_TARGET)
      c.error(
        file,
        jsonPath(["passes", item.passes.length - 1, "target"]),
        'must be "out": the last pass writes the result',
      );
    for (const [i, t] of item.targets.entries())
      if (!written.has(t.name))
        c.warn(file, jsonPath(["targets", i]), `"${t.name}" is never written`);

    return { uniforms, passUniforms, passFiles, shaders, bloom };
  }

  function checkParam(file: string, p: Param, i: number, keys: Map<string, number>): void {
    const at = jsonPath(["params", i]);
    const previous = keys.get(p.key);
    if (previous !== undefined)
      c.error(file, `${at}.key`, `repeats the key "${p.key}" of params[${previous}]`);
    else keys.set(p.key, i);
    if (RESERVED_KEYS.includes(p.key))
      c.error(file, `${at}.key`, `"${p.key}" is reserved for the host or the expression language`);
    if (isVocabularyKey(p.key)) {
      const types = vocabularyTypes(p.key);
      if (!types.includes(p.type))
        c.error(
          file,
          `${at}.type`,
          `must be ${types.join(" or ")} for the vocabulary key "${p.key}"; use a custom key for a ${p.type}`,
        );
    } else if (p.label === undefined) {
      c.error(file, at, `"${p.key}" is not in the parameter vocabulary, so it needs a "label"`);
    }
  }

  function compile(
    file: string,
    at: string,
    source: string,
    variables: readonly string[],
  ): Expr | null {
    if (source.length > MAX_EXPRESSION_LENGTH) {
      c.error(
        file,
        at,
        `is ${source.length} characters; an expression may have at most ${MAX_EXPRESSION_LENGTH}`,
      );
      return null;
    }
    const result = parseExpression(source, variables);
    if (result.ok) return result.expr;
    c.error(
      file,
      at,
      `${result.error.message} (at character ${result.error.offset + 1} of ${JSON.stringify(source)})`,
    );
    return null;
  }

  function checkAnimation(file: string, item: AnimationItem): void {
    if (item.kind === "combo" && item.duration !== undefined)
      c.error(
        file,
        "$.duration",
        'applies to "in" and "out" presets only: a combo runs the whole clip',
      );
    for (const [property, keys] of Object.entries(item.keys)) {
      if (!keys) continue;
      for (let i = 1; i < keys.length; i++)
        if (!(nth(keys, i).t > nth(keys, i - 1).t))
          c.error(
            file,
            jsonPath(["keys", property, i, "t"]),
            "must come after the key before it (times increase from 0 to 1)",
          );
      const head = nth(keys, 0);
      const tail = nth(keys, keys.length - 1);
      if (item.kind === "in" && !(tail.t === 1 && isNeutral(property, tail.v)))
        c.warn(
          file,
          jsonPath(["keys", property, keys.length - 1]),
          `should end at t 1 with ${JSON.stringify(NEUTRAL[property])}, so the clip is as it was set after the animation`,
        );
      if (item.kind === "out" && !(head.t === 0 && isNeutral(property, head.v)))
        c.warn(
          file,
          jsonPath(["keys", property, 0]),
          `should start at t 0 with ${JSON.stringify(NEUTRAL[property])}, so the clip is as it was set until the animation`,
        );
    }
  }

  function checkTextAnimation(file: string, item: TextAnimationItem): void {
    item.animators.forEach((animator, a) => {
      const at = (...rest: PropertyKey[]) => jsonPath(["animators", a, ...rest]);
      if (!(animator.start < animator.end))
        c.error(file, at("end"), "must be after `start`: the range needs time to pass the units");
      if (animator.seed !== 0 && animator.order !== "random")
        c.warn(file, at("seed"), 'only shuffles a "random" order');
      if (animator.spread > 0 && animator.unit === "all")
        c.warn(file, at("spread"), 'does nothing with the unit "all": there is one unit');
      checkTextKeys(file, ["animators", a, "properties"], animator.properties, item.kind);
    });
  }

  /**
   * Checks a text animator's keys: in time order, and for an "in" animation ending (for an "out"
   * one starting) where the text is as it was set; a loop's ends meet.
   */
  function checkTextKeys(
    file: string,
    base: readonly PropertyKey[],
    properties: Readonly<Record<string, unknown>>,
    kind: "in" | "out" | "loop" | undefined,
  ): void {
    const at = (...rest: PropertyKey[]) => jsonPath([...base, ...rest]);
    for (const [property, value] of Object.entries(properties)) {
      if (!value) continue;
      const keys = value as readonly { t: number; v: unknown }[];
      for (let i = 1; i < keys.length; i++)
        if (nth(keys, i).t < nth(keys, i - 1).t)
          c.error(
            file,
            at(property, i, "t"),
            "must not come before the key before it (times run from 0 to 1)",
          );
      const head = nth(keys, 0);
      const tail = nth(keys, keys.length - 1);
      const neutral = TEXT_NEUTRAL[property as TextAnimatorProperty];
      if (kind === "in" && !(tail.t === 1 && isTextNeutral(property, tail.v)))
        c.warn(
          file,
          at(property, keys.length - 1),
          `should end at t 1 with ${neutral}, so the text is as it was set after the animation`,
        );
      if (kind === "out" && !(head.t === 0 && isTextNeutral(property, head.v)))
        c.warn(
          file,
          at(property, 0),
          `should start at t 0 with ${neutral}, so the text is as it was set until the animation`,
        );
      if (
        kind === "loop" &&
        (head.t !== 0 || tail.t !== 1 || JSON.stringify(head.v) !== JSON.stringify(tail.v))
      )
        c.warn(
          file,
          at(property),
          "should end at t 1 where it starts at t 0, or the loop jumps every cycle",
        );
    }
  }

  /** `raw` is the item file as written, to tell a value given from a default. */
  function checkCaptionStyle(file: string, item: CaptionStyleItem, raw: unknown): void {
    const rawWords = (raw as { words?: readonly Record<string, unknown>[] }).words ?? [];
    if (item.base?.size === 0)
      c.error(file, "$.base.size", "must be more than 0: the captions would not show");
    if (item.emphasis !== undefined && Object.keys(item.emphasis).length === 0)
      c.warn(
        file,
        "$.emphasis",
        "changes nothing: give the emphasised words' style, or leave it out",
      );
    (item.words ?? []).forEach((animator, a) => {
      if (rawWords[a]?.["duration"] !== undefined && animator.drive !== "enter")
        c.warn(file, jsonPath(["words", a, "duration"]), 'only times an "enter" drive');
      if (item.show === "word" && (animator.select === "spoken" || animator.select === "upcoming"))
        c.warn(
          file,
          jsonPath(["words", a, "select"]),
          "selects nothing when one word shows at a time",
        );
      checkTextKeys(file, ["words", a, "properties"], animator.properties, undefined);
    });
    for (const slot of ["pageIn", "pageOut"] as const)
      item[slot]?.animators.forEach((animator, a) => {
        const at = (...rest: PropertyKey[]) => jsonPath([slot, "animators", a, ...rest]);
        if (!(animator.start < animator.end))
          c.error(file, at("end"), "must be after `start`: the range needs time to pass the units");
        if (animator.seed !== 0 && animator.order !== "random")
          c.warn(file, at("seed"), 'only shuffles a "random" order');
        if (animator.spread > 0 && animator.unit === "all")
          c.warn(file, at("spread"), 'does nothing with the unit "all": there is one unit');
        checkTextKeys(
          file,
          [slot, "animators", a, "properties"],
          animator.properties,
          slot === "pageIn" ? "in" : "out",
        );
      });
    if (
      item.base === undefined &&
      item.emphasis === undefined &&
      item.words === undefined &&
      item.pageIn === undefined &&
      item.pageOut === undefined &&
      item.placement === undefined
    )
      c.warn(file, "$", "is the default caption style: it sets no style, animation or placement");
  }

  function checkCurve(file: string, item: CurveItem): void {
    if (item.kind === "speed") {
      if (item.bezier !== undefined)
        c.error(file, "$.bezier", "is for easing curves; a speed curve has points");
      const points = item.points;
      if (!points) {
        c.error(file, "$.points", "is required for a speed curve");
        return;
      }
      if (nth(points, 0).x !== 0)
        c.error(file, "$.points[0].x", "must be 0: a speed curve starts at the clip's start");
      if (nth(points, points.length - 1).x !== 1)
        c.error(
          file,
          jsonPath(["points", points.length - 1, "x"]),
          "must be 1: a speed curve ends at the clip's end",
        );
      for (let i = 1; i < points.length; i++)
        if (!(nth(points, i).x - nth(points, i - 1).x >= 1e-6))
          c.error(
            file,
            jsonPath(["points", i, "x"]),
            "must be after the point before it (by at least 0.000001)",
          );
      return;
    }
    if (item.points !== undefined)
      c.error(file, "$.points", "is for speed curves; an easing has a bezier");
    if (item.bezier === undefined)
      c.error(file, "$.bezier", "is required for an easing: [x1, y1, x2, y2]");
  }

  /** Checks a sticker's picture; its path from the pack root, or null. */
  async function checkSticker(
    file: string,
    dir: string,
    item: StickerItem,
  ): Promise<string | null> {
    const kind = STICKER_FILES[item.kind];
    if (!kind.pattern.test(item.file)) {
      c.error(file, "$.file", `must be a ${kind.words} file for a sticker of kind "${item.kind}"`);
      return null;
    }
    const picture = resolvePath(dir, item.file);
    if (!exists(file, "$.file", picture, "the sticker file")) return null;
    const size = files.get(picture) ?? 0;
    if (size > LIMITS.stickerBytes) {
      c.error(picture, "", `is ${size} bytes; a sticker may be at most ${LIMITS.stickerBytes}`);
      return null;
    }
    if (item.kind === "lottie") {
      const text = await readText(picture, LIMITS.stickerBytes);
      if (text === null) return null;
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch (error) {
        c.error(picture, "", `is not valid JSON: ${(error as Error).message}`);
        return null;
      }
      for (const problem of lottieProblems(json)) c.error(picture, problem.path, problem.message);
      return picture;
    }
    const bytes = await source.read(picture);
    const found = pictureType(bytes);
    const extension = /\.([a-z]+)$/i.exec(item.file)?.[1]?.toLowerCase().replace("jpg", "jpeg");
    if (found === null) c.error(picture, "", "is not a PNG, JPEG, GIF or WebP picture");
    else if (found !== extension)
      c.error(
        picture,
        "",
        `is a ${found.toUpperCase()} picture, but its name ends in ".${extension}"`,
      );
    else if (found === "png" && item.kind === "animated" && !isAnimatedPng(bytes))
      c.error(picture, "", 'is a still PNG: use kind "image", or an animated PNG (APNG)');
    else if (found === "png" && item.kind === "image" && isAnimatedPng(bytes))
      c.warn(picture, "", 'is an animated PNG: with kind "image" only its first frame shows');
    return picture;
  }

  async function checkLut(file: string, filter: FilterItem, lutFile: string): Promise<void> {
    const isCube = /\.cube$/i.test(filter.lut);
    if (isCube) {
      if (filter.lutLayout !== undefined) c.error(file, "$.lutLayout", "applies to PNG LUTs only");
      const text = await readText(lutFile, LIMITS.lutBytes);
      if (text === null) return;
      const problem = cubeProblem(text);
      if (problem) c.error(lutFile, "", problem.message, problem.line);
      return;
    }
    if (filter.lutLayout === undefined) {
      c.error(file, "$.lutLayout", 'is required for a PNG LUT: "hald" or "strip"');
      return;
    }
    const header = await source.readRange(lutFile, 0, 24);
    const size = pngSize(header);
    if (!size) {
      c.error(lutFile, "", "is not a PNG image");
      return;
    }
    const problem = pngLutProblem(size.width, size.height, filter.lutLayout);
    if (problem) c.error(lutFile, "", problem);
  }
}

function checkLicence(
  c: Collector,
  file: string,
  base: string,
  licence: string,
  attribution: string | undefined,
): void {
  if ((FONT_ONLY_LICENCES as readonly string[]).includes(licence))
    c.error(
      file,
      `${base}.license`,
      `"${licence}" is allowed for fonts only, and this format version has no font items`,
    );
  if (requiresAttribution(licence) && attribution === undefined)
    c.error(
      file,
      `${base}.attribution`,
      `is required with ${licence}: the credit line shown in Attributions`,
    );
}

/** The first problem with a 3D .cube LUT's text, or null. */
export function cubeProblem(text: string): { line: number; message: string } | null {
  const lines = text.split(/\r?\n/);
  let size = 0;
  let rows = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = nth(lines, i).trim();
    if (line === "" || line.startsWith("#")) continue;
    const [word, ...rest] = line.split(/\s+/);
    if (word === "TITLE") continue;
    if (word === "LUT_1D_SIZE")
      return { line: i + 1, message: "is a 1D LUT; filters need a 3D LUT" };
    if (word === "LUT_3D_INPUT_RANGE" || word === "LUT_1D_INPUT_RANGE")
      return { line: i + 1, message: "has a shaper input range, which is not supported" };
    if (word === "LUT_3D_SIZE") {
      size = Number(rest[0]);
      if (!Number.isInteger(size) || size < 2 || size > 65)
        return { line: i + 1, message: "LUT_3D_SIZE must be a whole number from 2 to 65" };
      continue;
    }
    if (word === "DOMAIN_MIN" || word === "DOMAIN_MAX") {
      const want = word === "DOMAIN_MIN" ? 0 : 1;
      if (rest.length !== 3 || rest.some((v) => Number(v) !== want))
        return { line: i + 1, message: `${word} must be ${want} ${want} ${want}` };
      continue;
    }
    if (/^[A-Z_]+$/.test(word ?? ""))
      return { line: i + 1, message: `has an unknown keyword "${word}"` };
    if (size === 0) return { line: i + 1, message: "has data before LUT_3D_SIZE" };
    const values = [word, ...rest].map(Number);
    if (values.length !== 3 || values.some((v) => !Number.isFinite(v)))
      return { line: i + 1, message: "must hold three numbers" };
    rows++;
  }
  if (size === 0) return { line: 1, message: "has no LUT_3D_SIZE line" };
  if (rows !== size ** 3)
    return { line: lines.length, message: `has ${rows} rows; a size ${size} LUT has ${size ** 3}` };
  return null;
}

/** Width and height from a PNG's signature and IHDR chunk, or null when it is not a PNG. */
export function pngSize(header: Uint8Array): { width: number; height: number } | null {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (header.byteLength < 24 || signature.some((b, i) => header[i] !== b)) return null;
  const view = new DataView(header.buffer, header.byteOffset, header.byteLength);
  if (String.fromCharCode(...header.subarray(12, 16)) !== "IHDR") return null;
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

/** The problem with a PNG LUT's size for its layout, or null. */
export function pngLutProblem(
  width: number,
  height: number,
  layout: "hald" | "strip",
): string | null {
  if (layout === "hald") {
    const level = Math.round(Math.cbrt(width));
    if (width !== height || level ** 3 !== width || level < 2 || level > 8)
      return `is ${width}×${height}; a Hald LUT is square with a side of level³ pixels (level 2 to 8: 8, 27, … 512)`;
    return null;
  }
  if (height < 2 || height > 65 || width !== height * height)
    return `is ${width}×${height}; a strip LUT of size n is n² wide and n high (n from 2 to 65)`;
  return null;
}
