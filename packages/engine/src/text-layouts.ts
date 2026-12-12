// Fonts and layouts for text clips, in the render worker, the export worker and the golden page
// alike (no GPU here). Fonts are given as data (`TextFontData`: the sfnt files of each font key
// the project's texts name), read before or with the clips that use them: the editor resolves
// them from the project folder, the font cache or the font source (@renderly/fonts) and sends the
// bytes; an export carries the ones it needs in its snapshot. Nothing here reads files or the
// network, so a frame depends only on what it was given.
//
// The fallback chain is the given faces themselves: a character the requested font lacks is
// looked for in the other files of the same face (split by script), then in every other face, in
// the order given (the editor lists the project's fonts first, then stand-ins for scripts no
// project font covers).

import {
  captionPageTimes,
  type AnimatorValue,
  type CaptionStyleValue,
  type GraphText,
} from "@renderly/core";
import { captionStyleFromItem, type CaptionStyleItemData } from "./caption-styles";
import {
  fontKeyId,
  TextEngine,
  type FallbackChain,
  type FontKey,
  type FontProvider,
  type TextInput,
  type TextLayout,
  type LoadedFont,
} from "@renderly/text";
import { canvasColourRasteriser, type CanvasColourRasteriser } from "@renderly/text/gpu";
import type { Size } from "./layout";
import {
  FieldAtlases,
  frameTextFor,
  glyphStates,
  inputKey,
  placedTransform,
  textInput,
  textScene,
  textView,
  type TextScene,
} from "./text-scene";
import type { Transform } from "./timeline";
import type { AtlasPage, GlyphAtlas } from "@renderly/text";

/**
 * A text-related pack item (S4.5 `textAnimation`, S4.8 `captionStyle`) as the renderer is given
 * it, keyed by its item key (`pack/item@version`). Delivered like an effect item: to the render
 * worker by a `text-item` message, to the export worker in its settings (`textItems`), to golden
 * pages and still renderers through `Compositor.setTextItem`. Nothing is resolved here: a text
 * that names an item asks for it by key, type and pinned hash (`TextLayouts.item`).
 */
export interface TextItemData {
  /** The item type in the pack format ("textAnimation", "captionStyle"). */
  type: string;
  /** The content hash of the copy of the pack it came from (`sha256-…`). */
  hash: string;
  /** The item's definition as the pack validator parsed it (its JSON with defaults filled). */
  def: unknown;
}

/** The item types delivered as `TextItemData`. */
export const TEXT_ITEM_TYPES: readonly string[] = ["textAnimation", "captionStyle"];

/**
 * The text-related items of a pack the validator accepted, by key (`pack/item@version`), as the
 * renderer is given them. `hash` is the pack's content hash (`packContentHash`).
 */
/** Whether two font files hold the same bytes (the same array, or equal contents). */
function sameBytes(a: Uint8Array, b: Uint8Array | undefined): boolean {
  if (a === b) return true;
  if (!b || a.byteLength !== b.byteLength) return false;
  for (let i = 0; i < a.byteLength; i++) if (a[i] !== b[i]) return false;
  return true;
}

export function textItemsOf(
  pack: {
    manifest: { id: string; version: string };
    items: readonly { type: string; def: unknown }[];
  },
  hash: string,
): Record<string, TextItemData> {
  const out: Record<string, TextItemData> = {};
  for (const item of pack.items) {
    if (!TEXT_ITEM_TYPES.includes(item.type)) continue;
    const id = (item.def as { id: string }).id;
    out[`${pack.manifest.id}/${id}@${pack.manifest.version}`] = {
      type: item.type,
      hash,
      def: item.def,
    };
  }
  return out;
}

/** The files serving one font key, as a text style names it. */
export interface TextFontData {
  key: FontKey;
  /** sfnt files of the face (or of its stand-in), its main file first; none: missing. */
  files: { subset: string; bytes: Uint8Array }[];
}

/** A key without its subset: what a text style names. */
const faceId = (key: FontKey) =>
  fontKeyId({
    family: key.family,
    weight: key.weight,
    italic: key.italic,
    ...(key.axes ? { axes: key.axes } : {}),
  });

const LAYOUTS_KEPT = 64;

/** Why a text cannot be drawn yet, or how it was drawn. */
export type TextReadiness = "ready" | "waiting" | "failed";

export class TextLayouts {
  private readonly fonts = new Map<string, TextFontData>();
  private engine: Promise<TextEngine> | null = null;
  private loaded: TextEngine | null = null;
  private readonly layouts = new Map<string, TextLayout>();
  private readonly preparing = new Map<string, Promise<void>>();
  private readonly prepared = new Set<string>();
  /** Bumped when the fonts change: work started before is dropped. */
  private generation = 0;
  private readonly items = new Map<string, TextItemData>();
  /**
   * Draws colour glyphs (emoji) with the browser's own rasteriser from the given font bytes, where
   * there is an OffscreenCanvas (the render and export workers, pages); elsewhere (unit tests)
   * colour glyphs are not drawn.
   */
  private readonly colour: CanvasColourRasteriser | null =
    typeof OffscreenCanvas !== "undefined" && typeof FontFace !== "undefined"
      ? canvasColourRasteriser()
      : null;
  /** Colour fonts registered with the browser (a text using one waits until it is). */
  private readonly colourReady = new Set<LoadedFont>();

  constructor(
    /** Called when fonts a text waited for have loaded: the picture may change. */
    private readonly onReady?: () => void,
    /** Called once per problem (a text no font can draw, characters no font has). */
    private readonly onError?: (key: string, message: string) => void,
  ) {}

  /**
   * Gives the fonts for a key (replacing what it had), or takes them away (null). A text whose
   * fonts were never given waits for them; one given with no files shows in another face.
   */
  setFont(key: FontKey, data: TextFontData | null): void {
    const id = faceId(key);
    const before = this.fonts.get(id);
    if (before === data) return;
    if (data) this.fonts.set(id, data);
    else this.fonts.delete(id);
    this.reset();
  }

  /**
   * Gives every font at once (what is not listed is taken away). The same fonts given again (the
   * editor sends the whole list whenever it changes, and each message to a worker copies the
   * bytes) change nothing: dropping every layout then left a frame drawn meanwhile without its
   * texts, so a frame read just after differed from the export's.
   */
  setFonts(list: readonly TextFontData[]): void {
    const next = new Map(list.map((d) => [faceId(d.key), d]));
    const same =
      next.size === this.fonts.size &&
      [...next].every(([id, d]) => {
        const old = this.fonts.get(id);
        return (
          old !== undefined &&
          old.files.length === d.files.length &&
          old.files.every(
            (f, i) => f.subset === d.files[i]?.subset && sameBytes(f.bytes, d.files[i]?.bytes),
          )
        );
      });
    if (same) return;
    this.fonts.clear();
    for (const [id, d] of next) this.fonts.set(id, d);
    this.reset();
  }

  /** Gives a text-related pack item by its key (`pack/item@version`), or takes it away (null). */
  setItem(key: string, data: TextItemData | null): void {
    if (data) this.items.set(key, data);
    else this.items.delete(key);
  }

  /**
   * The definition of the item `key` of `type`, when the copy given is the one asked for: `hash`
   * is the project's pin ("" for the app's own packs, which are never pinned: any copy serves).
   * Undefined when it was not given (or is another copy): the caller draws without it.
   */
  item(key: string, type: string, hash: string): unknown {
    const found = this.items.get(key);
    return found && found.type === type && (hash === "" || found.hash === hash)
      ? found.def
      : undefined;
  }

  /** A pack text animation's animators (the `resolve` of core's `textGlyphStates`). */
  readonly animators = (key: string, hash: string): readonly AnimatorValue[] | undefined =>
    (this.item(key, "textAnimation", hash) as { animators?: AnimatorValue[] } | undefined)
      ?.animators;

  /** Caption styles converted from their items, once per item given. */
  private readonly captionStyles = new WeakMap<object, CaptionStyleValue>();

  /**
   * A caption style item's style (S4.8; the `captionStyle` of core's `frameTextAt`), or undefined
   * when it was not given: the caption then draws in the default style.
   */
  readonly captionStyle = (key: string, hash: string): CaptionStyleValue | undefined => {
    const def = this.item(key, "captionStyle", hash) as CaptionStyleItemData | undefined;
    if (!def) return undefined;
    let style = this.captionStyles.get(def);
    if (!style) {
      style = captionStyleFromItem(def);
      this.captionStyles.set(def, style);
    }
    return style;
  };

  private reset(): void {
    this.generation++;
    this.engine = null;
    this.loaded = null;
    this.layouts.clear();
    this.preparing.clear();
    this.prepared.clear();
    this.colourReady.clear();
  }

  private provider(): FontProvider {
    return {
      load: async (key) => {
        const data = this.fonts.get(faceId(key));
        if (!data) return null;
        const file =
          key.subset === undefined
            ? data.files[0]
            : data.files.find((f) => f.subset === key.subset);
        return file?.bytes ?? null;
      },
    };
  }

  /** The chain: a face's other files after it, then every given face. */
  private chain(): FallbackChain {
    const common: FontKey[] = [];
    for (const d of this.fonts.values()) if (d.files.length > 0) common.push(d.key);
    return {
      byScript: {},
      common,
      emoji: [],
      siblings: (key) => {
        if (key.subset !== undefined) return [];
        const d = this.fonts.get(faceId(key));
        return (d?.files ?? []).slice(1).map((f) => ({ ...key, subset: f.subset }));
      },
    };
  }

  private engineNow(): TextEngine | null {
    if (this.loaded) return this.loaded;
    if (!this.engine) {
      const generation = this.generation;
      this.engine = TextEngine.create(this.provider());
      void this.engine.then(
        (engine) => {
          if (generation !== this.generation) return;
          this.loaded = engine;
          this.onReady?.();
        },
        (error: unknown) => this.onError?.("text:engine", `Text cannot be drawn: ${String(error)}`),
      );
    }
    return null;
  }

  /** The fonts a text needs at this frame have all been given (or said to be missing). */
  private given(input: TextInput): boolean {
    return (input.runs ?? []).every((run) => this.fonts.has(faceId(run.style.font)));
  }

  /**
   * The layout of `input`, or "waiting" while its fonts load (`onReady` says when to try again),
   * or "failed" when no font can draw it (said once through `onError`).
   */
  layout(input: TextInput): TextLayout | "waiting" | "failed" {
    if (!this.given(input)) return "waiting";
    const engine = this.engineNow();
    if (!engine) return "waiting";
    const withChain: TextInput = { ...input, fallback: this.chain() };
    const fonts = [...new Set((input.runs ?? []).map((r) => faceId(r.style.font)))].sort();
    // The chain holds every given face, so what loads depends on the requested fonts only: a new
    // text in fonts already loaded is laid out at once.
    const prepareKey = fonts.join("/");
    if (!this.prepared.has(prepareKey)) {
      if (!this.preparing.has(prepareKey)) {
        const generation = this.generation;
        const job = engine.prepare(withChain).then(
          () => {
            if (generation !== this.generation) return;
            this.prepared.add(prepareKey);
            this.preparing.delete(prepareKey);
            this.onReady?.();
          },
          () => {
            if (generation !== this.generation) return;
            this.prepared.add(prepareKey);
            this.preparing.delete(prepareKey);
          },
        );
        this.preparing.set(prepareKey, job);
      }
      return "waiting";
    }
    const key = inputKey(input);
    const kept = this.layouts.get(key);
    if (kept) {
      this.layouts.delete(key);
      this.layouts.set(key, kept);
      return this.colourWaiting(kept) ? "waiting" : kept;
    }
    let layout: TextLayout;
    try {
      layout = engine.layout(withChain);
    } catch {
      const families = [...new Set((input.runs ?? []).map((r) => r.style.font.family))];
      this.onError?.(
        `text:font:${families.join(",")}`,
        `No font can draw text in ${families.join(", ")}: add a font to the project`,
      );
      return "failed";
    }
    if (layout.missing > 0) {
      const sample = input.text.length > 24 ? `${input.text.slice(0, 24)}…` : input.text;
      this.onError?.(
        `text:missing:${input.text}`,
        `${layout.missing} character${layout.missing === 1 ? "" : "s"} of “${sample}” ${layout.missing === 1 ? "is" : "are"} in no font of the project`,
      );
    }
    this.layouts.set(key, layout);
    if (this.layouts.size > LAYOUTS_KEPT) {
      const oldest = this.layouts.keys().next().value;
      if (oldest !== undefined) this.layouts.delete(oldest);
    }
    return this.colourWaiting(layout) ? "waiting" : layout;
  }

  /**
   * Whether `layout` draws colour glyphs from a font not yet registered with the browser: then
   * registering starts (once) and the text waits, so its first frame already has its emoji.
   */
  private colourWaiting(layout: TextLayout): boolean {
    if (!this.colour) return false;
    let waiting = false;
    for (const font of layout.fonts) {
      if (!font.colour || this.colourReady.has(font)) continue;
      waiting = true;
      const key = `colour:${font.id}`;
      if (this.preparing.has(key)) continue;
      const generation = this.generation;
      const done = () => {
        if (generation !== this.generation) return;
        this.colourReady.add(font);
        this.preparing.delete(key);
        this.onReady?.();
      };
      this.preparing.set(
        key,
        this.colour.prepare([font]).then(done, (error: unknown) => {
          this.onError?.(key, `Colour glyphs cannot be drawn: ${String(error)}`);
          done();
        }),
      );
    }
    return waiting;
  }

  /**
   * Resolves once the text engine has loaded and every text in `texts` (at its time) is laid out,
   * with the fonts that are still not given or not loaded ("Family 700 italic"; none when every
   * text can be drawn). An export refuses to write frames while that list is not empty.
   */
  async ready(texts: readonly { text: GraphText; time: number }[], size: Size): Promise<string[]> {
    // Each round starts what is missing (the engine, then each text's fonts) and waits for it.
    // A caption clip (S4.8) shows a page at a time: each page is asked for, once per set of fonts
    // (what loads depends on the requested fonts only, see `layout`).
    const inputs: TextInput[] = [];
    const seen = new Set<string>();
    for (const { text, time } of texts) {
      const times = text.caption ? captionPageTimes(text.caption, text.duration) : [time];
      for (const t of times) {
        const input = textInput(frameTextFor(text, t, size, this.captionStyle));
        if (!input) continue;
        const fonts = [...new Set((input.runs ?? []).map((r) => faceId(r.style.font)))]
          .sort()
          .join("/");
        if (text.caption && seen.has(fonts)) continue;
        seen.add(fonts);
        inputs.push(input);
      }
    }
    for (let round = 0; round < 8; round++) {
      let waiting = false;
      for (const input of inputs)
        if (this.given(input) && this.layout(input) === "waiting") waiting = true;
      if (!waiting) break;
      const pending: Promise<unknown>[] = [...this.preparing.values()];
      if (this.engine) pending.push(this.engine);
      await Promise.all(pending.map((p) => p.catch(() => undefined)));
    }
    const missing = new Set<string>();
    for (const input of inputs) {
      // Given but still loading: all its fonts are named; never given: the ones not given.
      const given = this.given(input);
      if (given && this.layout(input) !== "waiting") continue;
      for (const run of input.runs ?? []) {
        const font = run.style.font;
        if (!given && this.fonts.has(faceId(font))) continue;
        missing.add(
          [font.family, font.weight === 400 ? "" : String(font.weight), font.italic ? "italic" : ""]
            .filter(Boolean)
            .join(" "),
        );
      }
    }
    return [...missing];
  }

  /**
   * The scene that draws a text clip at clip time `time` with `transform` in a frame of `size`,
   * or a readiness when it cannot be drawn now.
   */
  scene(
    text: GraphText,
    time: number,
    transform: Transform,
    size: Size,
    atlases: FieldAtlases,
  ): TextScene | Exclude<TextReadiness, "ready"> | null {
    // S7.1: a text that does not change with time gives the same scene while its placement,
    // the frame's size and the atlas pages its glyphs sit on stay the same: kept, not rebuilt.
    const still = isStill(text);
    const kept = still ? this.stills.get(text) : undefined;
    if (
      kept &&
      kept.generation === this.generation &&
      kept.width === size.width &&
      kept.height === size.height &&
      sameValues(kept.transform, transform) &&
      pagesUnchanged(kept)
    ) {
      for (const [atlas, page] of kept.used) touchPage(atlas, page);
      return kept.scene;
    }
    const scene = this.buildScene(text, time, transform, size, atlases);
    if (still && scene && typeof scene !== "string")
      this.stills.set(text, {
        scene,
        generation: this.generation,
        width: size.width,
        height: size.height,
        transform: { ...transform },
        ...pageRecord(scene),
      });
    return scene;
  }

  /** Static texts' scenes (see `scene`), by the graph's text object. */
  private readonly stills = new WeakMap<GraphText, StillScene>();

  private buildScene(
    text: GraphText,
    time: number,
    transform: Transform,
    size: Size,
    atlases: FieldAtlases,
  ): TextScene | Exclude<TextReadiness, "ready"> | null {
    const frame = frameTextFor(text, time, size, this.captionStyle);
    const input = textInput(frame);
    if (!input) return null;
    const layout = this.layout(input);
    if (layout === "waiting" || layout === "failed") return layout;
    const states = glyphStates(layout, frame, this.animators);
    atlases.colourRasteriser = this.colour?.rasterise ?? null;
    return textScene(
      layout,
      frame,
      states,
      textView(layout, placedTransform(frame, layout, transform, size), size),
      size,
      atlases,
    );
  }
}

/** A static text's scene and what it was built from (`TextLayouts.scene`). */
interface StillScene {
  scene: TextScene;
  generation: number;
  width: number;
  height: number;
  transform: Transform;
  /** Each atlas's page generations when it was built, mask pages then colour pages. */
  generations: [GlyphAtlas, number[]][];
  /** The pages its glyphs are on. */
  used: [GlyphAtlas, number][];
}

/** A text drawn the same at every time: no keyed style, no animation, not a caption. */
function isStill(text: GraphText): boolean {
  return (
    !text.caption &&
    !text.counter?.keys &&
    !Object.values(text.keys ?? {}).some((keys) => keys.length > 0) &&
    !Object.values(text.animation ?? {}).some(Boolean)
  );
}

/** Same own values, compared by identity (a changed array or object counts as a change). */
function sameValues(a: object, b: object): boolean {
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  for (const k of ka) {
    const x = (a as Record<string, unknown>)[k];
    const y = (b as Record<string, unknown>)[k];
    // A compound's placement (S7.2) is made anew each frame: compared by its values.
    // The clip's opacity is applied when its scene is drawn, so one that changes (keyed, or
    // linked: S7.6) rebuilds nothing.
    if (k === "opacity") continue;
    if (k === "nest" && x && y && JSON.stringify(x) === JSON.stringify(y)) continue;
    if (x !== y) return false;
  }
  return true;
}

const pageGenerations = (atlas: GlyphAtlas): number[] =>
  [...atlas.pages, ...atlas.colourPages].map((page) => page.generation);

function pageRecord(scene: TextScene): Pick<StillScene, "generations" | "used"> {
  const used = new Map<string, [GlyphAtlas, number]>();
  for (const pass of scene.passes)
    for (const q of pass.quads) {
      const atlas = scene.atlases[q.atlas];
      if (q.shape !== 1 && atlas) used.set(`${q.atlas}/${q.page}`, [atlas, q.page]);
    }
  return {
    generations: scene.atlases.map((atlas) => [atlas, pageGenerations(atlas)]),
    used: [...used.values()],
  };
}

/** No page of the scene's atlases was evicted, reset or added since it was built. */
function pagesUnchanged(kept: StillScene): boolean {
  return kept.generations.every(([atlas, before]) => {
    const now = pageGenerations(atlas);
    return now.length === before.length && now.every((g, i) => g === before[i]);
  });
}

/** Marks a page a kept scene draws from as used this frame, as building the scene would. */
function touchPage(atlas: GlyphAtlas, index: number): void {
  const page: AtlasPage | undefined = atlas.pages[index] ?? atlas.colourPages[index];
  if (page) atlas.touch(page);
}
