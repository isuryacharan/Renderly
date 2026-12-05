// Caption styles in the editor (S4.8): the `captionStyle` items of every pack this browser has (the
// app's own `builtin.captions` and other catalogue packs, fetched when first used; packs a project
// pins). They are kept by the item library (`items/library.ts`) with the other text items, and
// reach the render and export workers the same way: by item key, as `TextItemData` (the engine
// link's `text-item` messages, an export's `textItems`). The graph names each caption clip's
// style by key and pinned hash; the renderer draws the copy whose hash is the pin ("" for the
// app's own packs, which are never pinned), else the default style until the item arrives.
//
// This file adds what the Captions tab needs on top: the picker's tiles, the style data for the
// fonts a project needs, loading the styles a project names, and applying a style.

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
import type { CatalogueItem } from "@renderly/packs";
import { catalogue as appCatalogue, type Catalogue } from "../effects/catalogue";
import { t } from "../i18n";
import { itemLibrary, type ItemLibrary } from "../items/library";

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

export class CaptionStyles {
  /** Styles converted from their items, once per item. */
  private readonly converted = new WeakMap<object, CaptionStyleValue | null>();

  constructor(
    private readonly items: ItemLibrary = itemLibrary,
    private readonly catalogue: Catalogue = appCatalogue,
  ) {}

  /**
   * The style of an item key and pinned hash, as the renderer would draw it: the app's own pack
   * (hash ""), or the copy whose hash is the pin. For the fonts a project needs.
   */
  readonly resolve: CaptionStyleResolver = (key, hash) => {
    const entry = this.items.captionStyle(key);
    if (!entry || (hash !== "" && entry.hash !== hash)) return undefined;
    let style = this.converted.get(entry.def);
    if (style === undefined) {
      try {
        style = captionStyleFromItem(entry.def as CaptionStyleItemData);
      } catch (error) {
        console.warn(`Caption style ${key} cannot be used`, error);
        style = null;
      }
      this.converted.set(entry.def, style);
    }
    return style ?? undefined;
  };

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
    for (const entry of this.items.captionStyles())
      if (!out.has(entry.key))
        out.set(entry.key, {
          key: entry.key,
          ref: refOf(entry.key),
          name: entry.def.name,
          description: entry.def.description ?? "",
          builtin: entry.builtin,
        });
    return [...out.values()];
  }

  /** Starts loading every style the project's caption clips name that is not here yet. */
  ensure(project: Project): void {
    for (const sequence of project.sequences)
      for (const track of sequence.tracks) {
        if (!isCaptionTrack(track)) continue;
        for (const clip of track.clips) {
          const ref = captionStyleRefOf(clip);
          if (!ref) continue;
          const key = captionStyleKey(ref);
          if (!this.items.captionStyle(key) && this.catalogue.item(key))
            this.catalogue.track(this.items.loadCaptionStyle(key));
        }
      }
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
    const entry = await itemLibrary.loadCaptionStyle(key);
    if (typeof entry === "string") return { ok: false, message: t("captions.style.unavailable") };
    style = refOf(entry.key);
    if (!entry.builtin) hash = entry.hash;
  }
  const result = store.dispatch({
    type: "captions.setStyle",
    payload: { ...target, style, ...(hash ? { hash } : {}) },
  });
  return result.ok ? { ok: true } : { ok: false, message: result.error.message };
}

/** The app's caption styles. */
export const captionStyles = new CaptionStyles();
