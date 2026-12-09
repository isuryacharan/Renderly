// The fonts text clips are drawn with (S4.3), as data for the render and export workers. The
// workers never read files or the network: this collects the font keys the project's texts name
// (each text's style and its runs), resolves each through the project's fonts (its folder, the
// font cache, the font source, or a stand-in: `FontLibrary.faces`) and hands the bytes over. A key
// that resolves to nothing is given with no files, so the text shows in another given face
// instead of waiting. The list changes when the texts name other fonts or the project's fonts
// change; the preview gets it through `subscribe`. An export asks `fontsFor` the project it
// snapshot: the list when it is resolved for exactly that project's fonts, else those fonts
// resolved for it, so an export started while fonts load waits for them instead of drawing its
// texts without their words (the export worker also refuses to start without them).

import {
  captionGraphOf,
  captionScriptFamilies,
  captionStyleOfGraph,
  captionTextStyle,
  MASK_TEXT_FONT,
  type CaptionStyleResolver,
  type Project,
} from "@renderly/core";
import type { FontKey } from "@renderly/fonts";
import type { TextFontData } from "@renderly/engine";
import { captionStyles } from "../captions/caption-styles";
import { itemLibrary } from "../items/library";
import { builtinFiles, isBuiltinFamily } from "./builtin";
import type { ProjectFonts } from "./project-fonts";

interface FontPatch {
  family?: string | undefined;
  weight?: number | undefined;
  italic?: boolean | undefined;
  axes?: Record<string, number> | undefined;
}
interface TextLike {
  type: string;
  /** A mask's shape and its words' font (version 18). */
  shape?: string;
  fontFamily?: string;
  fontWeight?: number;
  fontItalic?: boolean;
  style?: { font?: FontPatch };
  runs?: { style?: { font?: FontPatch } }[];
}

const fontKeyId = (key: FontKey) =>
  JSON.stringify([key.family, key.weight, key.italic, key.axes ?? null]);

const keyOf = (font: FontPatch): FontKey => ({
  family: font.family ?? "Geist",
  weight: font.weight ?? 400,
  italic: font.italic ?? false,
  ...(font.axes ? { axes: font.axes } : {}),
});

/**
 * Every font key the project's text clips name, without repeats, in project order. Caption clips
 * (S4.8) name their style's fonts (base and emphasis, `resolve` giving the style; else the default
 * caption style) and, at the base weight, the Noto family of each script their words use that a
 * Latin font does not cover (Arabic, Devanagari, ...): the text engine falls back through every
 * given face, so those words draw in a font made for them.
 */
export function textFontKeys(project: Project, resolve?: CaptionStyleResolver): FontKey[] {
  const keys = new Map<string, FontKey>();
  const add = (key: FontKey) => keys.set(fontKeyId(key), key);
  for (const sequence of project.sequences)
    for (const track of sequence.tracks)
      for (const clip of track.clips) {
        const caption = captionGraphOf(clip, project.packs);
        if (caption) {
          const style = captionStyleOfGraph(caption.caption, resolve);
          const base = captionTextStyle(caption.caption, caption.style, style).font;
          add(keyOf(base));
          const emphasis = style.emphasis?.font;
          if (emphasis)
            add(
              keyOf({
                ...base,
                ...Object.fromEntries(Object.entries(emphasis).filter(([, v]) => v !== undefined)),
              }),
            );
          for (const family of captionScriptFamilies(caption.caption.words))
            add(keyOf({ family, weight: base.weight }));
        }
        for (const component of clip.components as TextLike[]) {
          // A text mask (version 18) draws its words in its own font.
          if (component.type === "mask" && component.shape === "text")
            add(
              keyOf({
                family: component.fontFamily ?? MASK_TEXT_FONT.family,
                weight: component.fontWeight ?? MASK_TEXT_FONT.weight,
                italic: component.fontItalic ?? MASK_TEXT_FONT.italic,
              }),
            );
          if (component.type !== "text") continue;
          const base = component.style?.font ?? {};
          add(keyOf(base));
          for (const run of component.runs ?? [])
            if (run.style?.font) add(keyOf({ ...base, ...run.style.font }));
        }
      }
  return [...keys.values()];
}

export class TextFontFeed {
  private list: TextFontData[] = [];
  private wanted = "";
  /** The font keys `list` was resolved for. */
  private resolvedFor = "";
  private readonly listeners = new Set<() => void>();
  private generation = 0;
  private readonly unsubscribe: () => void;

  constructor(
    private readonly fonts: ProjectFonts,
    private readonly project: () => Project,
    subscribeProject: (listener: () => void) => () => void,
  ) {
    const stopProject = subscribeProject(() => this.refresh(false));
    const stopFonts = fonts.subscribe(() => this.refresh(true));
    // A caption style that arrives may name other fonts.
    const stopStyles = itemLibrary.subscribe(() => this.refresh(false));
    this.unsubscribe = () => {
      stopProject();
      stopFonts();
      stopStyles();
    };
    this.refresh(true);
  }

  /** The fonts resolved so far. */
  current(): TextFontData[] {
    return this.list;
  }

  /**
   * The fonts `project`'s texts need, resolved: at once when the feed already holds exactly those,
   * else resolved now (an export of a project whose fonts are still loading waits for them).
   */
  fontsFor(project: Project): Promise<TextFontData[]> {
    const keys = textFontKeys(project, captionStyles.resolve);
    if (keys.map(fontKeyId).join("\n") === this.resolvedFor) return Promise.resolve(this.list);
    return Promise.all(keys.map((key) => this.resolve(key)));
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private refresh(force: boolean): void {
    const project = this.project();
    const keys = textFontKeys(project, captionStyles.resolve);
    const wanted = keys.map(fontKeyId).join("\n");
    if (!force && wanted === this.wanted) return;
    this.wanted = wanted;
    const generation = ++this.generation;
    this.pending = Promise.all(keys.map((key) => this.resolve(key))).then(
      (list) => {
        if (generation !== this.generation) return;
        this.list = list;
        this.resolvedFor = wanted;
        for (const listener of this.listeners) listener();
      },
      () => undefined,
    );
  }

  private pending: Promise<void> = Promise.resolve();

  /**
   * Resolves once the fonts the project's texts (and text masks) need now are resolved and given
   * to the listeners (the preview), so a frame read next has them (tests, before they compare).
   */
  async idle(): Promise<void> {
    for (;;) {
      this.refresh(false);
      const generation = this.generation;
      await this.pending;
      if (generation === this.generation) return;
    }
  }

  private async resolve(key: FontKey): Promise<TextFontData> {
    const face = this.fonts.face(key);
    // A family that ships with the app (Geist), when the project has no face of its own for it.
    if (!face && isBuiltinFamily(key.family)) {
      const own = await builtinFiles(key);
      if (own && own.length > 0) return { key, files: own };
    }
    const files = await this.fonts.library.faces(key).catch(() => []);
    // The face's main file first: its own script, else Latin, else what comes first.
    const primary = face ? this.fonts.library.primaryFile(face)?.subset : undefined;
    const ordered = [
      ...files.filter((f) => f.subset === primary),
      ...files.filter((f) => f.subset !== primary),
    ];
    return { key, files: ordered.map((f) => ({ subset: f.subset, bytes: f.bytes })) };
  }

  dispose(): void {
    this.unsubscribe();
    this.listeners.clear();
  }
}

/** The open project's feed (one project is open per tab). */
export let textFontFeed: TextFontFeed | null = null;
const waiting = new Set<(feed: TextFontFeed | null) => void>();

declare global {
  interface Window {
    /** Dev builds only: the open project's font feed, for the end-to-end checks. */
    renderlyTextFonts?: TextFontFeed | null;
  }
}

export function setTextFontFeed(feed: TextFontFeed | null): void {
  textFontFeed = feed;
  if (import.meta.env.DEV) window.renderlyTextFonts = feed;
  for (const listener of waiting) listener(feed);
}

/** Calls `listener` with the feed now and whenever the open project's feed changes. */
export function onTextFontFeed(listener: (feed: TextFontFeed | null) => void): () => void {
  waiting.add(listener);
  listener(textFontFeed);
  return () => waiting.delete(listener);
}
