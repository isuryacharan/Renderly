// S3.10's pack items in the editor: animation presets, curve presets (speed and easing),
// adjustment presets and stickers, from every pack this browser has (the app's own and the
// catalogue's, fetched when first used; the pack cache; the personal pack). The effect library
// hands each pack it installs to `install` (as it does to the filter library), so whatever loads a
// pack also lists its items here.
//
// The library tabs list catalogue items before their pack is here (the index has their names and
// categories); applying one loads its pack first (`load`). Presets become ordinary project data
// when applied (keys, a speed curve, adjust values), so they are never pinned; a sticker is drawn
// from its pack, so its pack is pinned like an effect's (unless it is the app's own).

import { effectItemKey } from "@renderly/core";
import { stickerMime, type StickerData, type TextItemData } from "@renderly/engine";
import {
  hashOf,
  loadPackFromFiles,
  type AdjustmentItem,
  type AnimationItem,
  type CatalogueItem,
  type CurveItem,
  type PackFiles,
  type StickerItem,
  type CaptionStyleItem,
  type TextAnimationItem,
} from "@renderly/packs";
import { catalogue as appCatalogue, type Catalogue } from "../effects/catalogue";
import type { LibraryEntry } from "../effects/library";

export type PresetKind = "animation" | "curve" | "adjustment";

interface ItemBase {
  /** pack/item@version. */
  key: string;
  pack: string;
  version: string;
  /** The pack's content hash (what a project pins for a sticker). */
  hash: string;
  /** The app's own pack. */
  builtin: boolean;
  /** This browser's personal pack ("Save as pack item"). */
  personal: boolean;
}

export type PresetEntry = ItemBase &
  (
    | { kind: "animation"; def: AnimationItem }
    | { kind: "curve"; def: CurveItem }
    | { kind: "adjustment"; def: AdjustmentItem }
  );

export type StickerEntry = ItemBase & { kind: "sticker"; def: StickerItem; data: StickerData };

export type ItemEntry = PresetEntry | StickerEntry;

/** A text animation (S4.5): offered in a text clip's in, out or loop slot. */
export type TextAnimationEntry = ItemBase & { kind: "textAnimation"; def: TextAnimationItem };

/** A caption style (S4.8): a look for caption clips, chosen in the Captions tab. */
export type CaptionStyleEntry = ItemBase & { kind: "captionStyle"; def: CaptionStyleItem };

/** A text animation a slot can choose, as the inspector's picker lists it. */
export interface TextChoice {
  key: string;
  name: string;
  description: string;
  builtin: boolean;
  /** URLs of its still and looping preview, when the catalogue has them. */
  thumbnail?: string;
  preview?: string;
}

/** Library categories of presets, so the Presets tab groups them by what they do. */
export function presetCategory(entry: { kind: string; category?: string; curveKind?: string }) {
  if (entry.kind === "animation") return `animation-${entry.category ?? "combo"}`;
  if (entry.kind === "curve") return entry.curveKind === "easing" ? "easing" : "speed";
  return "adjustment";
}

const PRESET_KINDS: readonly string[] = ["animation", "curve", "adjustment"];

export class ItemLibrary {
  private readonly items = new Map<string, ItemEntry>();
  private readonly texts = new Map<string, TextAnimationEntry>();
  private readonly captions = new Map<string, CaptionStyleEntry>();
  private readonly listeners = new Set<() => void>();
  private version = 0;

  constructor(
    private readonly catalogue: Pick<
      Catalogue,
      "items" | "item" | "load" | "pack" | "url"
    > = appCatalogue,
  ) {}

  /** Installs of a loaded catalogue pack still running, by `id@version`. */
  private readonly installing = new Map<string, Promise<void>>();

  /**
   * Installs a pack the catalogue loaded, once however many callers ask at the same moment (Tab
   * across six caption styles asks six times before the pack is here); each install sends every
   * item to the renderer again.
   */
  private installLoaded(
    pack: string,
    version: string,
    files: PackFiles,
    options: { builtin: boolean },
  ): Promise<void> {
    const key = `${pack}@${version}`;
    let running = this.installing.get(key);
    if (!running) {
      running = this.install(files, options).finally(() => this.installing.delete(key));
      this.installing.set(key, running);
    }
    return running;
  }

  /**
   * Keeps the new item types of a pack (one that does not validate, or has none, adds nothing).
   * `personal` marks this browser's personal pack, whose items replace every earlier version's.
   */
  async install(
    files: PackFiles | Readonly<Record<string, Uint8Array | string>>,
    { builtin = false, personal = false }: { builtin?: boolean; personal?: boolean } = {},
  ): Promise<void> {
    const loaded = await loadPackFromFiles(files, builtin ? { allowBuiltin: true } : {});
    if (!loaded.ok) return;
    const { id: pack, version } = loaded.pack.manifest;
    const wanted = loaded.pack.items.filter(
      (i) =>
        PRESET_KINDS.includes(i.type) ||
        i.type === "sticker" ||
        i.type === "textAnimation" ||
        i.type === "captionStyle",
    );
    if (wanted.length === 0) return;
    const bytes = Object.fromEntries(
      Object.entries(files).map(([path, data]) => [
        path,
        typeof data === "string" ? new TextEncoder().encode(data) : data,
      ]),
    );
    const hash = await hashOf(bytes);
    if (personal) for (const [key, entry] of this.items) if (entry.personal) this.items.delete(key);
    for (const item of wanted) {
      const key = effectItemKey({ pack, item: item.def.id, version });
      const base = { key, pack, version, hash, builtin, personal };
      if (item.type === "textAnimation") {
        this.texts.set(key, { ...base, kind: "textAnimation", def: item.def });
      } else if (item.type === "captionStyle") {
        this.captions.set(key, { ...base, kind: "captionStyle", def: item.def });
      } else if (item.type === "sticker") {
        const file = bytes[item.file];
        if (!file) continue;
        this.items.set(key, {
          ...base,
          kind: "sticker",
          def: item.def,
          data: {
            key,
            kind: item.def.kind,
            bytes: file,
            mime: stickerMime(item.file, item.def.kind),
            loop: item.def.loop,
          },
        });
      } else if (item.type === "animation" || item.type === "curve" || item.type === "adjustment")
        this.items.set(key, { ...base, kind: item.type, def: item.def } as PresetEntry);
    }
    this.changed();
  }

  get(key: string): ItemEntry | undefined {
    return this.items.get(key);
  }

  /** Presets that are here (loaded), optionally of one kind. */
  presets(kind?: PresetKind): PresetEntry[] {
    return [...this.items.values()].filter(
      (i): i is PresetEntry => i.kind !== "sticker" && (kind === undefined || i.kind === kind),
    );
  }

  /** Text animations that are here (loaded) for a slot (S4.5). */
  textAnimations(slot: "in" | "out" | "loop"): TextAnimationEntry[] {
    return [...this.texts.values()].filter((entry) => entry.def.kind === slot);
  }

  /** A loaded text animation by its key (pack/item@version). */
  textAnimation(key: string): TextAnimationEntry | undefined {
    return this.texts.get(key);
  }

  /**
   * Every text-related item here as the renderer is given it, by key (the preview and an export
   * get them all: they are small JSON). A project draws only the copy whose hash it pins.
   */
  textItems(): Record<string, TextItemData> {
    const out: Record<string, TextItemData> = {};
    for (const [key, entry] of [...this.texts, ...this.captions])
      out[key] = { type: entry.kind, hash: entry.hash, def: entry.def };
    return out;
  }

  /** Caption styles that are here (loaded), S4.8. */
  captionStyles(): CaptionStyleEntry[] {
    return [...this.captions.values()];
  }

  /** A loaded caption style by its key (pack/item@version). */
  captionStyle(key: string): CaptionStyleEntry | undefined {
    return this.captions.get(key);
  }

  /** Makes sure a caption style's pack is here (fetched once if needed): the entry, or why not. */
  async loadCaptionStyle(key: string): Promise<CaptionStyleEntry | string> {
    const here = this.captions.get(key);
    if (here) return here;
    const listed = this.catalogue.item(key);
    if (!listed) return "That caption style is not in the library.";
    const loaded = await this.catalogue.load(listed.pack, listed.version);
    if (!loaded.ok) return `${listed.name} could not be loaded: ${loaded.reasons.join("; ")}.`;
    await this.installLoaded(listed.pack, listed.version, loaded.files, {
      builtin: loaded.pack.builtin,
    });
    return this.captions.get(key) ?? `${listed.name} cannot be used here.`;
  }

  /**
   * The text animations a slot can choose (S4.5): catalogue items (listed before their pack is
   * here, with their still and preview), then loaded ones the catalogue does not list (installed
   * or pinned packs).
   */
  textChoices(slot: "in" | "out" | "loop"): TextChoice[] {
    const out = new Map<string, TextChoice>();
    const media = (path: string | undefined) => (path ? this.catalogue.url(path) : undefined);
    for (const item of this.catalogue.items()) {
      if (item.kind !== "textAnimation" || item.variant !== slot) continue;
      const thumbnail = media(item.thumbnail);
      const preview = media(item.preview);
      out.set(item.key, {
        key: item.key,
        name: item.name,
        description: item.description ?? "",
        builtin: item.pack.startsWith("builtin."),
        ...(thumbnail ? { thumbnail } : {}),
        ...(preview ? { preview } : {}),
      });
    }
    for (const entry of this.textAnimations(slot))
      if (!out.has(entry.key))
        out.set(entry.key, {
          key: entry.key,
          name: entry.def.name,
          description: entry.def.description ?? "",
          builtin: entry.builtin,
        });
    return [...out.values()];
  }

  /** Makes sure a text animation's pack is here (fetched once if needed): the entry, or why not. */
  async loadText(key: string): Promise<TextAnimationEntry | string> {
    const here = this.texts.get(key);
    if (here) return here;
    const listed = this.catalogue.item(key);
    if (!listed) return "That text animation is not in the library.";
    const loaded = await this.catalogue.load(listed.pack, listed.version);
    if (!loaded.ok) return `${listed.name} could not be loaded: ${loaded.reasons.join("; ")}.`;
    await this.installLoaded(listed.pack, listed.version, loaded.files, {
      builtin: loaded.pack.builtin,
    });
    return this.texts.get(key) ?? `${listed.name} cannot be used here.`;
  }

  /** Stickers that are here (loaded). */
  stickers(): StickerEntry[] {
    return [...this.items.values()].filter((i): i is StickerEntry => i.kind === "sticker");
  }

  /** Curve presets of one kind that are here. */
  curves(kind: "speed" | "easing"): (PresetEntry & { kind: "curve" })[] {
    return this.presets("curve").filter(
      (p): p is PresetEntry & { kind: "curve" } => p.kind === "curve" && p.def.kind === kind,
    );
  }

  /**
   * The library tab's tiles: catalogue items of the tab's kinds (loaded or not, from the index),
   * then items here that the catalogue does not list (the personal pack, packs added by hand).
   */
  entries(tab: "presets" | "stickers"): LibraryEntry[] {
    const kinds = tab === "stickers" ? ["sticker"] : PRESET_KINDS;
    const out = new Map<string, LibraryEntry>();
    const media = (path: string | undefined) => (path ? this.catalogue.url(path) : undefined);
    for (const item of this.catalogue.items()) {
      if (!kinds.includes(item.kind)) continue;
      const loaded = this.items.get(item.key);
      out.set(item.key, this.entry(item, loaded, media));
    }
    for (const entry of this.items.values()) {
      if (!kinds.includes(entry.kind) || out.has(entry.key)) continue;
      out.set(entry.key, {
        key: entry.key,
        kind: entry.kind,
        name: entry.def.name,
        description: entry.def.description ?? "",
        category: entry.personal ? "personal" : categoryOf(entry),
        tags: entry.def.tags ?? [],
        builtin: entry.builtin,
      });
    }
    return [...out.values()];
  }

  private entry(
    item: CatalogueItem,
    loaded: ItemEntry | undefined,
    media: (path: string | undefined) => string | undefined,
  ): LibraryEntry {
    const thumbnail = media(item.thumbnail);
    const preview = media(item.preview);
    return {
      key: item.key,
      kind: item.kind,
      name: item.name,
      description: item.description ?? "",
      category: loaded
        ? categoryOf(loaded)
        : item.kind === "sticker"
          ? (item.category ?? "other")
          : presetCategory({
              kind: item.kind,
              ...(item.kind === "animation" ? { category: item.variant ?? "combo" } : {}),
              ...(item.kind === "curve" ? { curveKind: item.variant ?? "speed" } : {}),
            }),
      tags: item.tags ?? [],
      builtin: item.pack.startsWith("builtin."),
      ...(thumbnail ? { thumbnail } : {}),
      ...(preview ? { preview } : {}),
    };
  }

  /** Makes sure an item's pack is here (fetched once if needed): the item, or why not. */
  async load(key: string): Promise<{ ok: true; item: ItemEntry } | { ok: false; message: string }> {
    const here = this.items.get(key);
    if (here) return { ok: true, item: here };
    const listed = this.catalogue.item(key);
    if (!listed) return { ok: false, message: "That item is not in the library." };
    const loaded = await this.catalogue.load(listed.pack, listed.version);
    if (!loaded.ok)
      return {
        ok: false,
        message: `${listed.name} could not be loaded: ${loaded.reasons.join("; ")}.`,
      };
    await this.installLoaded(listed.pack, listed.version, loaded.files, {
      builtin: loaded.pack.builtin,
    });
    const item = this.items.get(key);
    return item
      ? { ok: true, item }
      : { ok: false, message: `${listed.name} cannot be used here.` };
  }

  /** Makes sure every catalogue pack with items of these kinds is here (presets are small). */
  async loadKinds(kinds: readonly string[]): Promise<void> {
    const packs = new Map<string, CatalogueItem>();
    for (const item of this.catalogue.items())
      if (
        kinds.includes(item.kind) &&
        !this.items.has(item.key) &&
        !this.texts.has(item.key) &&
        !this.captions.has(item.key)
      )
        packs.set(`${item.pack}@${item.version}`, item);
    await Promise.all([...packs.values()].map((item) => this.load(item.key)));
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

/** A loaded item's library category. */
function categoryOf(entry: ItemEntry): string {
  if (entry.kind === "sticker") return entry.def.category ?? "other";
  return presetCategory({
    kind: entry.kind,
    ...(entry.kind === "animation" ? { category: entry.def.kind } : {}),
    ...(entry.kind === "curve" ? { curveKind: entry.def.kind } : {}),
  });
}

/** The app's one item library. */
export const itemLibrary = new ItemLibrary();

declare global {
  interface Window {
    /** Development builds: the item library, for browser checks. */
    renderlyItems?: ItemLibrary;
  }
}
if (import.meta.env.DEV && typeof window !== "undefined") window.renderlyItems = itemLibrary;
