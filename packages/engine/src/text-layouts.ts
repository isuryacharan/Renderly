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

import { captionPageTimes, type AnimatorValue, type GraphText } from "@renderly/core";
import {
  fontKeyId,
  TextEngine,
  type FallbackChain,
  type FontKey,
  type FontProvider,
  type TextInput,
  type TextLayout,
} from "@renderly/text";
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
  private readonly animations = new Map<string, { hash: string; animators: AnimatorValue[] }>();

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

  /** Gives every font at once (what is not listed is taken away). */
  setFonts(list: readonly TextFontData[]): void {
    const next = new Map(list.map((d) => [faceId(d.key), d]));
    const same =
      next.size === this.fonts.size &&
      [...next].every(([id, d]) => {
        const old = this.fonts.get(id);
        return (
          old !== undefined &&
          old.files.length === d.files.length &&
          old.files.every((f, i) => f.bytes === d.files[i]?.bytes)
        );
      });
    if (same) return;
    this.fonts.clear();
    for (const [id, d] of next) this.fonts.set(id, d);
    this.reset();
  }

  /** A pack's text animation (`pack/item@version`), with its content hash, or null to forget it. */
  setAnimation(key: string, data: { hash: string; animators: AnimatorValue[] } | null): void {
    if (data) this.animations.set(key, data);
    else this.animations.delete(key);
  }

  private reset(): void {
    this.generation++;
    this.engine = null;
    this.loaded = null;
    this.layouts.clear();
    this.preparing.clear();
    this.prepared.clear();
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
      return kept;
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
    return layout;
  }

  /** Resolves once the text engine has loaded and every text in `texts` (at time 0) is laid out. */
  async ready(texts: readonly { text: GraphText; time: number }[], size: Size): Promise<void> {
    // Each round starts what is missing (the engine, then each text's fonts) and waits for it.
    // A caption clip (S4.8) shows a page at a time: each page is asked for, once per set of fonts
    // (what loads depends on the requested fonts only, see `layout`).
    const inputs: TextInput[] = [];
    const seen = new Set<string>();
    for (const { text, time } of texts) {
      const times = text.caption ? captionPageTimes(text.caption, text.duration) : [time];
      for (const t of times) {
        const input = textInput(frameTextFor(text, t, size));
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
      if (!waiting) return;
      const pending: Promise<unknown>[] = [...this.preparing.values()];
      if (this.engine) pending.push(this.engine);
      await Promise.all(pending.map((p) => p.catch(() => undefined)));
    }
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
    const frame = frameTextFor(text, time, size);
    const input = textInput(frame);
    if (!input) return null;
    const layout = this.layout(input);
    if (layout === "waiting" || layout === "failed") return layout;
    const states = glyphStates(layout, frame, (item, hash) => {
      const found = this.animations.get(item);
      return found && (hash === "" || found.hash === hash) ? found.animators : undefined;
    });
    const placed = placedTransform(frame, layout, transform, size);
    return textScene(layout, frame, states, textView(layout, placed, size), size, atlases);
  }
}
