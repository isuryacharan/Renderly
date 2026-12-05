// Caption styles in the editor (S4.8): the `captionStyle` items of every pack this browser has (the
// app's own `builtin.captions` and other catalogue packs, fetched when first used; packs a project
// pins), turned into core's style data (`captionStyleFromItem`).
//
// Delivery to the workers: a caption clip's style travels inside the frame graph. `resolver`
// gives `evaluateSequence` (the engine link, an export's snapshot) the style of each clip's item;
// the graph's caption clips then carry their style data in their `GraphText`, through the edit
// list, to the render and export workers. A style that is not here yet draws in the default
// caption style until it loads, and the link sends the graph again when it does (`subscribe`).
// A pack's copy is used only when its hash is the one the project pins (builtin. packs are never
// pinned).

import {
  captionStyleKey,
  isCaptionTrack,
  type CaptionStyleRefValue,
  type CaptionStyleResolver,
  type CaptionStyleValue,
  type Clip,
  type Project,
  type ProjectStore,
} from "@renderly/core";
import { captionStyleFromItem, type CaptionStyleItemData } from "@renderly/engine";
import { hashOf, loadPackFromFiles, type CatalogueItem, type PackFiles } from "@renderly/packs";
import { catalogue as appCatalogue, type Catalogue } from "../effects/catalogue";
import { t } from "../i18n";

declare global {
  interface Window {
    /** Dev builds only: the caption style library, for the end-to-end checks. */
    renderlyCaptionStyles?: CaptionStyleLibrary;
  }
}

/** A caption style that is here. */
export interface CaptionStyleEntry {
  /** pack/item@version. */
  key: string;
  ref: CaptionStyleRefValue;
  name: string;
  description: string;
  /** The pack's content hash (what a project pins for a pack that is not the app's own). */
  hash: string;
  builtin: boolean;
  style: CaptionStyleValue;
}

/** A style the picker shows: here, or listed by the catalogue and fetched when first used. */
export interface CaptionStyleTile {
  key: string;
  ref: CaptionStyleRefValue;
  name: string;
  description: string;
  builtin: boolean;
  thumbnail?: string;
  preview?: string;
}

const refOf = (key: string): CaptionStyleRefValue => {
  const slash = key.indexOf("/");
  const at = key.lastIndexOf("@");
  return { pack: key.slice(0, slash), item: key.slice(slash + 1, at), version: key.slice(at + 1) };
};

export class CaptionStyleLibrary {
  /** By key, every copy that is here (a pack version may come in several copies). */
  private readonly styles = new Map<string, CaptionStyleEntry[]>();
  private readonly listeners = new Set<() => void>();
  private version = 0;

  constructor(private readonly catalogue: Catalogue = appCatalogue) {
    // A catalogue pack that arrives (used by the project, hovered in the picker).
    catalogue.onPack((files, pack) => this.install(files, { builtin: pack.builtin }));
  }

  /** Keeps a pack's caption styles (a pack that does not validate, or has none, adds nothing). */
  async install(files: PackFiles, { builtin = false }: { builtin?: boolean } = {}): Promise<void> {
    const loaded = await loadPackFromFiles(files, builtin ? { allowBuiltin: true } : {});
    if (!loaded.ok) return;
    const items = loaded.pack.items.filter((i) => i.type === "captionStyle");
    if (items.length === 0) return;
    const { id: pack, version } = loaded.pack.manifest;
    const hash = await hashOf(files);
    for (const item of items) {
      const def = item.def as CaptionStyleItemData & {
        id: string;
        name: string;
        description?: string;
      };
      const ref = { pack, item: def.id, version };
      const key = captionStyleKey(ref);
      let style: CaptionStyleValue;
      try {
        style = captionStyleFromItem(def);
      } catch (error) {
        console.warn(`Caption style ${key} cannot be used`, error);
        continue;
      }
      const copies = (this.styles.get(key) ?? []).filter((e) => e.hash !== hash);
      copies.push({
        key,
        ref,
        name: def.name,
        description: def.description ?? "",
        hash,
        builtin,
        style,
      });
      this.styles.set(key, copies);
    }
    this.changed();
  }

  /** A style that is here, by key (the first copy). */
  get(key: string): CaptionStyleEntry | undefined {
    return this.styles.get(key)?.[0];
  }

  /**
   * The style of a reference for `project`: the app's own pack's, or the copy whose hash the
   * project pins. Undefined when it is not here (the clip draws in the default style).
   */
  resolver(project: Pick<Project, "packs">): CaptionStyleResolver {
    return (ref) => {
      const copies = this.styles.get(captionStyleKey(ref));
      if (!copies) return undefined;
      if (ref.pack.startsWith("builtin.")) return copies[0]?.style;
      const pin = project.packs.find((p) => p.id === ref.pack && p.version === ref.version);
      return copies.find((c) => c.hash === pin?.hash)?.style;
    };
  }

  /** The picker's tiles: the catalogue's caption styles, then those here it does not list. */
  tiles(): CaptionStyleTile[] {
    const out = new Map<string, CaptionStyleTile>();
    const media = (path: string | undefined) => (path ? this.catalogue.url(path) : undefined);
    for (const item of this.catalogue.items() as readonly (CatalogueItem & { kind: string })[]) {
      if (item.kind !== "captionStyle") continue;
      const thumbnail = media(item.thumbnail);
      const preview = media(item.preview);
      out.set(item.key, {
        key: item.key,
        ref: refOf(item.key),
        name: item.name,
        description: item.description ?? "",
        builtin: item.pack.startsWith("builtin."),
        ...(thumbnail ? { thumbnail } : {}),
        ...(preview ? { preview } : {}),
      });
    }
    for (const [key, copies] of this.styles) {
      const entry = copies[0];
      if (!entry || out.has(key)) continue;
      out.set(key, {
        key,
        ref: entry.ref,
        name: entry.name,
        description: entry.description,
        builtin: entry.builtin,
      });
    }
    return [...out.values()];
  }

  /** Makes sure a style's pack is here (fetched once from the catalogue if needed). */
  async load(key: string): Promise<CaptionStyleEntry | undefined> {
    const here = this.get(key);
    if (here) return here;
    const listed = this.catalogue.item(key);
    if (!listed) return undefined;
    const loaded = await this.catalogue.load(listed.pack, listed.version);
    if (loaded.ok) await this.install(loaded.files, { builtin: loaded.pack.builtin });
    return this.get(key);
  }

  /** Starts loading every style the project's caption clips name that is not here yet. */
  ensure(project: Project): void {
    for (const sequence of project.sequences)
      for (const track of sequence.tracks) {
        if (!isCaptionTrack(track)) continue;
        for (const clip of track.clips) {
          const ref = (clip.components as Record<string, unknown>[]).find(
            (c) => c["type"] === "captionStyle",
          ) as CaptionStyleRefValue | undefined;
          if (!ref) continue;
          const key = captionStyleKey({ pack: ref.pack, item: ref.item, version: ref.version });
          if (!this.styles.has(key) && this.catalogue.item(key))
            this.catalogue.track(this.load(key));
        }
      }
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  get revision(): number {
    return this.version;
  }

  private changed(): void {
    this.version++;
    for (const listener of this.listeners) listener();
  }
}

/** The caption style a clip names, or null (the default style). */
export function captionStyleRefOf(clip: Clip | undefined): CaptionStyleRefValue | null {
  const found = (clip?.components as Record<string, unknown>[] | undefined)?.find(
    (c) => c["type"] === "captionStyle",
  ) as CaptionStyleRefValue | undefined;
  return found ? { pack: found.pack, item: found.item, version: found.version } : null;
}

/** Sets `clips`' style (or every caption clip of `sequence`) to the style of `key`, null: default. */
export async function applyCaptionStyle(
  store: ProjectStore,
  target: { clips: string[] } | { sequence: string },
  key: string | null,
): Promise<{ ok: true } | { ok: false; message: string }> {
  let style: CaptionStyleRefValue | null = null;
  let hash: string | undefined;
  if (key) {
    const entry = await captionStyles.load(key);
    if (!entry) return { ok: false, message: t("captions.style.unavailable") };
    style = entry.ref;
    if (!entry.builtin) hash = entry.hash;
  }
  const result = store.dispatch({
    type: "captions.setStyle",
    payload: { ...target, style, ...(hash ? { hash } : {}) },
  });
  return result.ok ? { ok: true } : { ok: false, message: result.error.message };
}

/** The app's one caption style library. */
export const captionStyles = new CaptionStyleLibrary();
if (import.meta.env.DEV && typeof window !== "undefined")
  window.renderlyCaptionStyles = captionStyles;
