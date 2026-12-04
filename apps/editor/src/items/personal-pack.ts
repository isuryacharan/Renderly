// The personal pack (S3.10, spec §7.6 "Save as pack item"): presets saved from the editor
// (animation, curve, adjustment) go into one pack kept in this browser's private file system
// (OPFS `personal-pack/`), listed in the library like any pack's items, and exported as a zip
// archive that validates, ready to share or to send to the store later.
//
// Every save writes a new patch version (a pack version never changes once made, AGENTS rule 7);
// the files are validated before they are kept, so the folder always holds a valid pack. Without
// a private file system the pack lasts for this page only.

import type { Clip, Key } from "@renderly/core";
import {
  loadPackFromArchive,
  loadPackFromFiles,
  writeZip,
  type AdjustmentItem,
  type AnimationItem,
  type CurveItem,
  type PackIssue,
} from "@renderly/packs";
import { itemLibrary } from "./library";

declare global {
  interface Window {
    /** Dev builds only: the personal pack, for the end-to-end checks. */
    renderlyPersonalPack?: PersonalPack;
  }
}

export const PERSONAL_PACK_ID = "personal.my-presets";
const FOLDER = "personal-pack";

type Files = Record<string, Uint8Array>;
type Def = Omit<AnimationItem, "id"> | Omit<CurveItem, "id"> | Omit<AdjustmentItem, "id">;
export type SavedKind = "animation" | "curve" | "adjustment";

const text = (value: unknown) => new TextEncoder().encode(`${JSON.stringify(value, null, 2)}\n`);
const json = (bytes: Uint8Array | undefined): unknown =>
  bytes ? JSON.parse(new TextDecoder().decode(bytes)) : undefined;

/** "Warm sunset!" → "warm-sunset" (an item id: lowercase words joined by dashes). */
export function slug(name: string): string {
  const out = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/, "");
  return out || "preset";
}

interface Manifest {
  version: string;
  items: { type: string; path: string }[];
}

function manifest(version: string, items: Manifest["items"]) {
  return {
    format: "renderly-pack",
    formatVersion: 1,
    id: PERSONAL_PACK_ID,
    version,
    name: "My presets",
    description: "Presets saved from the editor with Save as pack item.",
    author: { name: "Renderly user" },
    license: "CC0-1.0",
    requires: { renderly: ">=1.0", inputs: [] },
    items,
  };
}

export class PersonalPack {
  private files: Files = {};
  readonly ready: Promise<void>;
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly folder: () => Promise<FileSystemDirectoryHandle | null> = async () => {
      try {
        return await (
          await navigator.storage.getDirectory()
        ).getDirectoryHandle(FOLDER, {
          create: true,
        });
      } catch {
        return null;
      }
    },
  ) {
    this.ready = this.read();
  }

  private async read(): Promise<void> {
    const dir = await this.folder();
    if (!dir) return;
    const files: Files = {};
    const walk = async (handle: FileSystemDirectoryHandle, prefix: string) => {
      for await (const [name, entry] of (
        handle as unknown as { entries(): AsyncIterable<[string, FileSystemHandle]> }
      ).entries()) {
        if (entry.kind === "directory")
          await walk(entry as FileSystemDirectoryHandle, `${prefix}${name}/`);
        else
          files[`${prefix}${name}`] = new Uint8Array(
            await (await (entry as FileSystemFileHandle).getFile()).arrayBuffer(),
          );
      }
    };
    await walk(dir, "").catch(() => undefined);
    if (!files["pack.json"]) return;
    const loaded = await loadPackFromFiles(files);
    if (!loaded.ok) return; // never use a pack that does not validate
    this.files = files;
    await itemLibrary.install(files, { personal: true });
    this.changed();
  }

  /** How many items the pack has. */
  get size(): number {
    return (json(this.files["pack.json"]) as Manifest | undefined)?.items.length ?? 0;
  }

  /** The pack's current version, or null before the first save. */
  get version(): string | null {
    return (json(this.files["pack.json"]) as Manifest | undefined)?.version ?? null;
  }

  /**
   * Adds an item as the next patch version of the pack: validated, kept, and listed in the library.
   * Returns its key (pack/item@version) or the problems.
   */
  async save(
    kind: SavedKind,
    def: Def,
  ): Promise<{ ok: true; key: string } | { ok: false; problems: string[] }> {
    await this.ready;
    const old = json(this.files["pack.json"]) as Manifest | undefined;
    const items = old?.items ?? [];
    const taken = new Set(items.map((i) => i.path));
    const base = slug(def.name);
    let id = base;
    for (let n = 2; taken.has(`${kind}s/${id}.json`); n++) id = `${base}-${n}`;
    const [major = 1, minor = 0, patch = -1] = (old?.version ?? "1.0.-1").split(".").map(Number);
    const version = `${major}.${minor}.${patch + 1}`;
    const path = `${kind}s/${id}.json`;
    const files: Files = {
      ...this.files,
      "pack.json": text(manifest(version, [...items, { type: kind, path }])),
      [path]: text({ id, ...def }),
    };
    const loaded = await loadPackFromFiles(files);
    if (!loaded.ok)
      return {
        ok: false,
        problems: loaded.issues
          .filter((i) => i.severity === "error")
          .map((i) => `${i.file} ${i.path}: ${i.message}`),
      };
    const dir = await this.folder();
    if (dir) {
      await write(dir, path, files[path] as Uint8Array);
      await write(dir, "pack.json", files["pack.json"] as Uint8Array);
    }
    this.files = files;
    await itemLibrary.install(files, { personal: true });
    this.changed();
    return { ok: true, key: `${PERSONAL_PACK_ID}/${id}@${version}` };
  }

  /** The pack as a zip archive, checked by the validator first (null when it has no items). */
  async archive(): Promise<{ bytes: Uint8Array; name: string; issues: PackIssue[] } | null> {
    await this.ready;
    if (!this.files["pack.json"]) return null;
    const ordered = Object.fromEntries(
      Object.keys(this.files)
        .sort()
        .map((path) => [path, this.files[path] as Uint8Array]),
    );
    const bytes = await writeZip(ordered);
    const checked = await loadPackFromArchive(bytes);
    return {
      bytes,
      name: `${PERSONAL_PACK_ID}@${this.version ?? "1.0.0"}.zip`,
      issues: checked.issues,
    };
  }

  /** Validates a zip archive (the end-to-end check reads the downloaded file back with it). */
  async validate(
    bytes: Uint8Array,
  ): Promise<{ ok: boolean; issues: PackIssue[]; items: string[] }> {
    const result = await loadPackFromArchive(bytes);
    return {
      ok: result.ok,
      issues: result.issues,
      items: result.ok ? result.pack.items.map((i) => `${i.type}:${i.def.id}`) : [],
    };
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }
}

async function write(dir: FileSystemDirectoryHandle, path: string, bytes: Uint8Array) {
  const parts = path.split("/");
  const name = parts.pop() as string;
  let at = dir;
  for (const part of parts) at = await at.getDirectoryHandle(part, { create: true });
  const writable = await (await at.getFileHandle(name, { create: true })).createWritable();
  await writable.write(bytes as BlobPart);
  await writable.close();
}

// ---- presets from a clip ----

type TransformLike = Record<string, unknown> & { keys?: Record<string, Key[]> };
const component = (clip: Clip, type: string) =>
  (clip.components as TransformLike[]).find((c) => c["type"] === type);

/** The span's Bézier from the stored handles of two keys (or a named easing). */
type PresetEase = "linear" | "hold" | [number, number, number, number];
function easeOf(a: Key, b: Key): PresetEase {
  if (a.ease === "hold") return "hold";
  if (a.ease === "linear" || (!a.out && !b.in)) return "linear";
  const span = b.t - a.t;
  if (span <= 0) return "linear";
  const clamp = (v: number) => Math.min(1, Math.max(0, v));
  const out = a.out ?? [span / 3, 0];
  const into = b.in ?? [-span / 3, 0];
  return [clamp(out[0] / span), out[1], clamp(1 + into[0] / span), 1 + into[1]];
}

/**
 * An animation preset ("combo") from a clip's transform keys, relative to how the clip is set:
 * opacity and scale as factors of its own values, position and rotation as offsets. Null when the
 * clip has no keys on those properties.
 */
export function animationFromClip(clip: Clip, name: string): Omit<AnimationItem, "id"> | null {
  const transform = component(clip, "transform");
  if (!transform?.keys) return null;
  const pair = (v: unknown, fallback: number): [number, number] =>
    Array.isArray(v) ? [Number(v[0] ?? fallback), Number(v[1] ?? fallback)] : [fallback, fallback];
  const round = (v: number) => Math.round(v * 1e6) / 1e6;
  const keys: Record<string, unknown[]> = {};
  for (const property of ["opacity", "scale", "position", "rotation"] as const) {
    const list = transform.keys[property];
    if (!list || list.length === 0) continue;
    const own = transform[property];
    keys[property] = list.map((key, i) => {
      const next = list[i + 1];
      const t = round(Math.min(1, Math.max(0, key.t / clip.duration)));
      let v: unknown;
      if (property === "opacity") {
        const base = typeof own === "number" && own > 0 ? own : 1;
        v = round(Math.min(1, Math.max(0, Number(key.v) / base)));
      } else if (property === "rotation")
        v = round(Number(key.v) - (typeof own === "number" ? own : 0));
      else if (property === "scale") {
        const [bx, by] = pair(own, 1);
        const [x, y] = pair(key.v, 1);
        v = [round(Math.max(0.001, x / (bx || 1))), round(Math.max(0.001, y / (by || 1)))];
      } else {
        const [bx, by] = pair(own, 0);
        const [x, y] = pair(key.v, 0);
        v = [round(x - bx), round(y - by)];
      }
      return { t, v, ...(next ? { ease: easeOf(key, next) } : {}) };
    });
    // Times must increase: drop keys that rounded onto the one before.
    keys[property] = (keys[property] as { t: number }[]).filter(
      (k, i, all) => i === 0 || k.t > (all[i - 1] as { t: number }).t,
    );
  }
  if (Object.keys(keys).length === 0) return null;
  return { name, kind: "combo", keys } as Omit<AnimationItem, "id">;
}

/** A speed curve preset from a clip's speed curve; null without one. */
export function curveFromClip(clip: Clip, name: string): Omit<CurveItem, "id"> | null {
  const speed = component(clip, "speed") as { curve?: { x: number; v: number }[] } | undefined;
  if (!speed?.curve || speed.curve.length < 2) return null;
  return { name, kind: "speed", points: speed.curve.map((p) => ({ x: p.x, v: p.v })) };
}

/** An adjustment preset from a clip's colour values (those not 0); null when all are 0. */
export function adjustmentFromClip(clip: Clip, name: string): Omit<AdjustmentItem, "id"> | null {
  const adjust = component(clip, "adjust");
  if (!adjust) return null;
  const values: Record<string, number> = {};
  for (const [field, value] of Object.entries(adjust))
    if (field !== "type" && field !== "keys" && typeof value === "number" && value !== 0)
      values[field] = value;
  return Object.keys(values).length > 0 ? ({ name, values } as Omit<AdjustmentItem, "id">) : null;
}

/** The app's one personal pack. */
export const personalPack = new PersonalPack();
if (import.meta.env.DEV && typeof window !== "undefined")
  window.renderlyPersonalPack = personalPack;
