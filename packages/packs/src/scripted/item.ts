// Scripted pack items (tier 2, spec §7.4), prototype of S3.9. Not part of pack format version 1:
// scripted packs are first-party only until M7, so they have a loader of their own here and stay
// out of the validator, the catalogue and the library (the app's own scripted pack lives in
// packs/scripted, which nothing user-facing reads). When the community tier opens, this item type
// moves into the format proper with the sandbox the decision record recommends.
//
// A scripted transition is an item file with the usual transition fields, plus `script` (a
// JavaScript file defining `setup`, `frame` and, for simulations, `step`) and, optionally,
// `temporal` and `budget`. Its shaders are the .vert, .frag and .glsl files in its folder, which
// the script's programs name by path from the item file.

import { z } from "../zod";
import { EASINGS, ITEM_ID_PATTERN, PACK_ID_PATTERN } from "../manifest";
import { VERSION_PATTERN } from "../version";

const Slug = z.string().regex(ITEM_ID_PATTERN, "must be lowercase words joined by dashes");
const FilePath = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[^\\:*?"<>|]+$/, "must be a relative path with forward slashes");

/** `temporal: simulated`: state carried from step to step, at a fixed step (spec §7.4). */
export const temporalSchema = z.strictObject({
  mode: z.literal("simulated"),
  /** Steps over the whole transition (its progress 0 to 1), whatever its length. */
  steps: z.number().int().min(1).max(10_000),
  /** Steps between checkpoints the host keeps (default 16). */
  checkpointEvery: z.number().int().min(1).max(1000).optional(),
});

export const scriptedTransitionSchema = z.strictObject({
  id: Slug.max(48),
  name: z.string().trim().min(1).max(60),
  description: z.string().max(500).optional(),
  category: Slug.max(32).optional(),
  tags: z.array(Slug.max(32)).max(16).optional(),
  script: FilePath.regex(/\.js$/, 'must end in ".js"'),
  defaultDuration: z.number().min(0.05).max(10),
  overlap: z.boolean(),
  easing: z
    .union([
      z.enum(EASINGS),
      z.tuple([z.number().min(0).max(1), z.number(), z.number().min(0).max(1), z.number()]),
    ])
    .default("linear"),
  temporal: temporalSchema.optional(),
});

export const scriptedPackSchema = z.strictObject({
  format: z.literal("renderly-pack"),
  formatVersion: z.literal(1),
  id: z.string().max(64).regex(PACK_ID_PATTERN),
  version: z.string().regex(VERSION_PATTERN),
  name: z.string().trim().min(1).max(60),
  description: z.string().max(500).optional(),
  author: z.strictObject({ name: z.string().min(1).max(60) }),
  license: z.literal("Apache-2.0"),
  /** First-party only (until M7): never listed, installed or offered to people. */
  firstParty: z.literal(true),
  items: z
    .array(
      z.strictObject({
        type: z.literal("scripted-transition"),
        path: FilePath.regex(/\.json$/),
      }),
    )
    .min(1)
    .max(100),
});

export type ScriptedTransitionItem = z.output<typeof scriptedTransitionSchema>;
export type Temporal = z.output<typeof temporalSchema>;

/** A scripted transition as the engine is given it (compositor `setEffectItem`). */
export interface ScriptedItemData {
  kind: "transition";
  scripted: true;
  pack: string;
  version: string;
  /** The pack's content hash ("" for the app's own packs). */
  hash: string;
  item: ScriptedTransitionItem;
  /** The script's text and its path from the pack root (for messages). */
  script: string;
  scriptFile: string;
  /** Shader files by path from the item file. */
  shaders: Readonly<Record<string, string>>;
}

export const isScriptedItem = (data: unknown): data is ScriptedItemData =>
  typeof data === "object" && data !== null && (data as { scripted?: unknown }).scripted === true;

/** Limits on a scripted item's files. */
export const SCRIPT_FILE_LIMITS = { scriptBytes: 256 * 1024, shaderBytes: 64 * 1024, shaders: 32 };

const SHADER_FILE = /\.(vert|frag|glsl)$/;

/**
 * Loads a scripted pack from its files: checks pack.json and every item file, and gathers each
 * item's script and shaders. Problems are "file: reason" lines, all at once.
 */
export function loadScriptedPack(
  files: Readonly<Record<string, string | Uint8Array>>,
): { ok: true; items: ScriptedItemData[] } | { ok: false; problems: string[] } {
  const decoder = new TextDecoder();
  const text = (path: string): string | null => {
    const data = files[path];
    return data === undefined ? null : typeof data === "string" ? data : decoder.decode(data);
  };
  const problems: string[] = [];
  const parse = (path: string): unknown => {
    const t = text(path);
    if (t === null) {
      problems.push(`${path}: missing`);
      return null;
    }
    try {
      return JSON.parse(t);
    } catch (error) {
      problems.push(`${path}: not JSON (${(error as Error).message})`);
      return null;
    }
  };
  const issues = (path: string, error: z.ZodError) =>
    error.issues.map((i) => `${path} $.${i.path.join(".")}: ${i.message}`);
  const manifestJson = parse("pack.json");
  if (manifestJson === null) return { ok: false, problems };
  const manifest = scriptedPackSchema.safeParse(manifestJson);
  if (!manifest.success) return { ok: false, problems: issues("pack.json", manifest.error) };
  const pack = manifest.data;
  if (!pack.id.startsWith("builtin."))
    return {
      ok: false,
      problems: ['pack.json $.id: scripted packs are the app\'s own ("builtin.") until M7'],
    };
  const items: ScriptedItemData[] = [];
  const ids = new Set<string>();
  for (const entry of pack.items) {
    const json = parse(entry.path);
    if (json === null) continue;
    const parsed = scriptedTransitionSchema.safeParse(json);
    if (!parsed.success) {
      problems.push(...issues(entry.path, parsed.error));
      continue;
    }
    const item = parsed.data;
    if (ids.has(item.id)) problems.push(`${entry.path} $.id: "${item.id}" is used twice`);
    ids.add(item.id);
    const dir = entry.path.includes("/")
      ? entry.path.slice(0, entry.path.lastIndexOf("/") + 1)
      : "";
    const scriptFile = `${dir}${item.script}`;
    const script = text(scriptFile);
    if (script === null) problems.push(`${entry.path} $.script: no file ${scriptFile}`);
    else if (script.length > SCRIPT_FILE_LIMITS.scriptBytes)
      problems.push(`${scriptFile}: over ${SCRIPT_FILE_LIMITS.scriptBytes} bytes`);
    const shaders: Record<string, string> = {};
    for (const path of Object.keys(files)) {
      if (!path.startsWith(dir) || !SHADER_FILE.test(path)) continue;
      const source = text(path) ?? "";
      if (source.length > SCRIPT_FILE_LIMITS.shaderBytes)
        problems.push(`${path}: over ${SCRIPT_FILE_LIMITS.shaderBytes} bytes`);
      shaders[path.slice(dir.length)] = source;
    }
    if (Object.keys(shaders).length > SCRIPT_FILE_LIMITS.shaders)
      problems.push(`${entry.path}: more than ${SCRIPT_FILE_LIMITS.shaders} shader files`);
    if (script !== null)
      items.push({
        kind: "transition",
        scripted: true,
        pack: pack.id,
        version: pack.version,
        hash: "",
        item,
        script,
        scriptFile,
        shaders,
      });
  }
  return problems.length > 0 ? { ok: false, problems } : { ok: true, items };
}
