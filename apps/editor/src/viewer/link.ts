// Keeps the engine showing what the project says. Every project, media or view change is
// evaluated (core `evaluateSequence`) and, when what plays changed (`graphHash`), sent to the
// engine as an in-place update: one at a time, always the newest. The playhead comes back from
// the render worker through shared memory and is copied into the view store once per display
// frame while playing, so nothing goes through React.
//
// A playhead the user moves turns into a seek (a click), a scrub (a drag), or a restart (while
// playing). `peek` shows another time without moving the playhead (the edge frame while trimming).
//
// The matte view (S2.7) shows the selected clip's layer as its alpha; it follows the selection.
// `pickKeyColour` is the eyedropper: the clip's own picture under a point of the frame.
//
// The hover preview (S3.4): `previewEffect` shows a library item on one clip through the engine's
// override channel. It sends no command and changes nothing in the project, so it adds no undo
// step and never reaches the saved project or an export (the export worker is given the project,
// not this link's override). The override follows the clip as edits move it between layers.

import type { ProjectLuts } from "../colour/luts";
import { catalogue } from "../effects/catalogue";
import { effectLibrary } from "../effects/library";
import { itemLibrary } from "../items/library";
import { captionStyles } from "../captions/caption-styles";
import { onTextFontFeed, textFontFeed } from "../fonts/text-fonts";
import { onProjectProxies, projectProxies } from "../proxies/proxies";
import { onPrerender, prerender } from "../prerender/prerender";
import { onReverseCopies, reverseCopies } from "../reverse/copies";
import { transitionLibrary } from "../effects/transitions";
import {
  audioGraphHash,
  cutPoints,
  evaluateAudio,
  evaluateSequence,
  flicksPerFrame,
  frameAt,
  graphHash,
  sourcePreview,
  type EffectParamValue,
  type Project,
  type ProjectStore,
  type SequenceGraph,
  type TextAnimationSlot,
  type TextAnimationUseValue,
  type ViewStore,
} from "@renderly/core";
import {
  mediaImageKey,
  cutsFromGraph,
  effectDataKey,
  OUTPUT_SAMPLE_RATE,
  planMix,
  type EffectItemData,
  type StickerData,
  type AudioOpenResult,
  type CachedRange,
  type MixPlan,
  type Preview,
  type PreviewOverride,
  type RenderStats,
  type ViewerView,
} from "@renderly/engine";
import type { AudioOutput } from "@renderly/audio";
import type { MediaStatus } from "../editor/media-status";
import { MeterState } from "./meters";
import { imageData } from "../export/images";
import { t } from "../i18n";
import { codecName } from "@renderly/storage";

/** Why a source's sound cannot play, in words; undefined when it plays or the file has none. */
function soundReason(result: AudioOpenResult): string | undefined {
  if (result.ok) return undefined;
  switch (result.reason) {
    case "no-audio-track":
      return undefined;
    case "unsupported-codec":
      return t("bin.sound.codec", { codec: result.codec ? codecName(result.codec) : "its" });
    case "unsupported-sample-rate":
      return t("bin.sound.rate", { rate: String(result.sampleRate) });
    case "unsupported-format":
      return t("bin.sound.format");
  }
}

/** How long a paused project rests before its prerendered ranges are looked up for it, ms. */
const OFFER_MS = 250;

/** Refreshes to wait for a play request to take effect before giving up (about 2 s at 60 Hz). */
const START_TIMEOUT_REFRESHES = 120;

export class EngineLink {
  private readonly sources = new Map<File, number>();
  /** The files the pictures last sent were decoded from (originals or proxies). */
  private pictureFiles: File[] = [];
  /** Why a source's sound cannot play, by source index (none: it plays, or has no sound). */
  private readonly soundReasons = new Map<number, string>();
  private sourceCount = 0;
  /** The image files (decision 0064) the renderer has, by key. */
  private readonly sentImages = new Map<string, File>();
  private sentHash: string | null = null;
  /** The timeline plays at least to here (a recording is running, S8.4); 0 when not. */
  private heldOpen = 0;
  /** The prerendered ranges the engine may play (S9.3), and the wait before they are renewed. */
  private offered: CachedRange[] = [];
  private offerTimer: ReturnType<typeof setTimeout> | null = null;
  private syncing = false;
  private again = false;
  private graph: SequenceGraph | null = null;
  /** The mix last sent to the engine (the null test renders it again through export). */
  private mix: MixPlan | null = null;
  /** Ids of the tracks that sound, in the mix's order: which meter is which. */
  private soundTracks: string[] = [];
  private lastMeterAt = 0;
  /** What the level meters show, read from the mix once per display frame. */
  readonly meters = new MeterState();
  /** The playhead as the engine last reported it, so its echo in the view store is ignored. */
  private engineTime: number | null = null;
  private seekChain: Promise<unknown> = Promise.resolve();
  private seekWanted: number | null = null;
  private frameId = 0;
  /** The engine's first (empty) load is done: updates can be sent. */
  private loaded = false;
  /** The renderer has reported playing since the last play request. */
  private started = false;
  /** The renderer's refresh count when the last play was requested. */
  private startRefresh = 0;
  /** A peek was showing: when it ends, the viewer goes back to the playhead. */
  private peeking = false;
  /** The hover preview: a library item shown on a clip (S3.4), and what was last sent for it. */
  private hover: {
    clip: string;
    key: string;
    /** Pack Studio (S3.6): the item in development itself, and the values it is shown with. */
    item?: EffectItemData;
    params?: Record<string, EffectParamValue>;
  } | null = null;
  /** The caption style picker's hover preview (S4.8): a style shown on a caption clip. */
  private captionHover: { clip: string; key: string } | null = null;
  /** The hover preview of a text animation on a text clip (S4.5). */
  private textHover: {
    clip: string;
    slot: TextAnimationSlot;
    use: TextAnimationUseValue;
  } | null = null;
  /** The item in development last given to the renderer (Pack Studio), by key. */
  private studioItem: { key: string; item: EffectItemData } | null = null;
  private sentOverride = "null";
  /** The matte view is on, and the layer it was last sent for (null: the picture). */
  private matteOn = false;
  private matteLayer: number | null = null;
  private readonly cleanup: (() => void)[] = [];
  private closed = false;
  /** Updates sent to the engine, and how long the last one took (for tests). */
  updates = 0;
  lastUpdateMs = 0;
  /**
   * For each update while playing: display refreshes between the edit and the engine having
   * applied it (its next refresh shows it). 1 means the next frame on screen has the edit.
   */
  readonly updateRefreshes: number[] = [];
  /** Engine errors since the link started, and its latest stats report. */
  readonly errors: string[] = [];
  stats: RenderStats | null = null;

  /** Shows an error and keeps it in `errors` (tests read it). */
  private report(message: string): void {
    this.errors.push(message);
    this.onError(message);
  }

  constructor(
    readonly preview: Preview,
    private readonly store: ProjectStore,
    private readonly view: ViewStore,
    private readonly status: MediaStatus,
    private readonly onError: (message: string) => void,
    /** The project's colour lookup tables, handed to the renderer as they are read. */
    private readonly luts?: ProjectLuts,
  ) {
    if (luts) {
      const sent = new Set<string>();
      const push = () => {
        for (const [id, lut] of luts.all())
          if (!sent.has(id)) {
            sent.add(id);
            preview.setLut(id, lut);
          }
        for (const id of [...sent])
          if (!luts.get(id)) {
            sent.delete(id);
            preview.setLut(id, null);
          }
      };
      push();
      this.cleanup.push(luts.subscribe(push));
      // Background pictures (version 18) travel the same way.
      const pictures = luts.pictures;
      const sentPictures = new Map<string, unknown>();
      const pushPictures = () => {
        for (const [file, image] of pictures.all())
          if (sentPictures.get(file) !== image) {
            sentPictures.set(file, image);
            preview.setBackgroundImage(file, image);
          }
        for (const file of [...sentPictures.keys()])
          if (!pictures.get(file)) {
            sentPictures.delete(file);
            preview.setBackgroundImage(file, null);
          }
      };
      pushPictures();
      this.cleanup.push(pictures.subscribe(pushPictures));
    }
    // Pack effects (S3.2): every item the project may run goes to the renderer (S3.5: the copy
    // it pins; one missing everywhere is taken away, so its effects are passed through). One that
    // cannot run is skipped there; its reason shows once here (not an engine error).
    const sentEffects = new Map<string, EffectItemData>();
    const pushEffects = () => {
      const runnable = effectLibrary.runnable();
      for (const [key, item] of runnable) {
        if (sentEffects.get(key) === item) continue;
        sentEffects.set(key, item);
        preview.setEffectItem(key, item);
      }
      for (const key of [...sentEffects.keys()])
        if (!runnable.has(key)) {
          sentEffects.delete(key);
          preview.setEffectItem(key, null);
        }
      // A hovered item whose pack just arrived (packs load on demand): show it now.
      if (this.hover) this.sendOverride();
    };
    pushEffects();
    this.cleanup.push(effectLibrary.subscribe(pushEffects));
    // Transitions (S3.3) run on the same runtime, through the same channel. They are the app's
    // own (`builtin.transitions`), so they keep a set of their own: the effects' clean-up above
    // takes away what the effect library does not list.
    const sentTransitions = new Set<string>();
    const pushTransitions = () => {
      for (const item of transitionLibrary.all()) {
        const key = effectDataKey(item);
        if (sentTransitions.has(key)) continue;
        sentTransitions.add(key);
        preview.setEffectItem(key, item);
      }
    };
    pushTransitions();
    this.cleanup.push(transitionLibrary.subscribe(pushTransitions));
    // Stickers (S3.10): every sticker item this browser has goes to the renderer (they are small
    // pictures); a sticker clip whose item is not here draws nothing until its pack arrives.
    const sentStickers = new Map<string, StickerData>();
    const pushStickers = () => {
      for (const entry of itemLibrary.stickers()) {
        if (sentStickers.get(entry.key) === entry.data) continue;
        sentStickers.set(entry.key, entry.data);
        preview.setSticker(entry.key, entry.data);
      }
    };
    pushStickers();
    this.cleanup.push(itemLibrary.subscribe(pushStickers));
    // Text-related pack items (S4.5 text animations): every one this browser has goes to the
    // renderer by key (small JSON); a text draws only the copy its project pins, and one whose
    // item is not here draws unanimated until its pack arrives.
    const sentTextItems = new Map<string, unknown>();
    const pushTextItems = () => {
      const items = itemLibrary.textItems();
      for (const [key, item] of Object.entries(items)) {
        if (sentTextItems.get(key) === item.def) continue;
        sentTextItems.set(key, item.def);
        preview.setTextItem(key, item);
      }
      for (const key of [...sentTextItems.keys()])
        if (!(key in items)) {
          sentTextItems.delete(key);
          preview.setTextItem(key, null);
        }
    };
    pushTextItems();
    this.cleanup.push(itemLibrary.subscribe(pushTextItems));
    // Text clips' fonts (S4.3), as data: the list the open project's texts need, sent whole.
    let stopFonts: (() => void) | null = null;
    this.cleanup.push(
      onTextFontFeed((feed) => {
        stopFonts?.();
        stopFonts = null;
        if (!feed) return;
        const push = () => preview.setTextFonts(feed.current());
        push();
        stopFonts = feed.subscribe(push);
      }),
      () => stopFonts?.(),
    );
    preview.onEffectError((key, message) => {
      effectLibrary.reportError(key, message);
      this.onError(message);
    });
    preview.onError((message) => this.errors.push(message));
    // A sound that fails while decoding: the clip says so (the rest of it is silent).
    preview.audio.onSourceError((source, message) => {
      if (this.closed) return;
      this.soundReasons.set(source, t("bin.sound.failed", { message }));
      this.showSoundProblems();
    });
    preview.onStats((stats) => {
      this.stats = stats;
      effectLibrary.reportTimes(stats.effects);
      prerender?.report(stats);
    });
    preview.onRangeFailed((key) => {
      this.offered = this.offered.filter((range) => range.key !== key);
      prerender?.failed(key);
    });
    this.cleanup.push(store.subscribe(() => this.sync()));
    // Proxies switched on or off, made or removed: the pictures' files change (decision 0048).
    let unsubscribeProxies: (() => void) | null = null;
    this.cleanup.push(
      onProjectProxies((proxies) => {
        unsubscribeProxies?.();
        unsubscribeProxies = proxies?.subscribe(() => void this.sync()) ?? null;
        void this.sync();
      }),
    );
    this.cleanup.push(() => unsubscribeProxies?.());
    // A reverse copy made or gone: what reversed clips play from changes (decision 0052).
    let unsubscribeCopies: (() => void) | null = null;
    this.cleanup.push(
      onReverseCopies((copies) => {
        unsubscribeCopies?.();
        unsubscribeCopies = copies?.subscribe(() => void this.sync()) ?? null;
        void this.sync();
      }),
    );
    this.cleanup.push(() => unsubscribeCopies?.());
    // Ranges rendered, deleted or no longer good (decision 0055).
    let unsubscribeRanges: (() => void) | null = null;
    this.cleanup.push(
      onPrerender((value) => {
        unsubscribeRanges?.();
        unsubscribeRanges = value?.subscribe(() => this.renewRanges()) ?? null;
        this.renewRanges();
      }),
      () => unsubscribeRanges?.(),
      () => this.offerTimer !== null && clearTimeout(this.offerTimer),
    );
    this.cleanup.push(status.subscribe(() => this.sync()));
    this.cleanup.push(
      view.select(
        (s) => s.playhead,
        (t) => this.playheadMoved(t),
      ),
    );
    this.cleanup.push(
      view.select(
        (s) => s.scrubbing,
        (on) => (on ? this.startScrub() : this.endScrub()),
      ),
    );
    this.cleanup.push(
      view.select(
        (s) => s.peek,
        (t) => (t === null ? this.endScrub() : this.scrubTo(t)),
      ),
    );
    this.cleanup.push(
      view.select(
        (s) => s.sequence,
        () => this.sync(),
      ),
    );
    this.cleanup.push(
      view.select(
        (s) => s.selection,
        () => this.sendMatte(),
      ),
    );
    this.cleanup.push(
      view.select(
        (s) => s.source?.media ?? null,
        () => this.sync(),
      ),
      view.select(
        (s) => s.suggestion,
        () => this.sync(),
      ),
    );
    const loop = (now: number) => {
      this.frameId = requestAnimationFrame(loop);
      this.follow();
      this.meters.update(
        this.preview.audio.levels,
        this.soundTracks,
        Math.min(0.1, (now - (this.lastMeterAt || now)) / 1000),
      );
      this.lastMeterAt = now;
    };
    this.frameId = requestAnimationFrame(loop);
  }

  async start(): Promise<void> {
    const sequence = this.sequence();
    if (!sequence) return;
    await this.preview.load([], [], { width: sequence.width, height: sequence.height });
    // Edits made while the engine was loading were not sent (the load would have wiped them):
    // send the project as it is now.
    this.loaded = true;
    await this.sync();
    // A preview started again (after a worker failure or a GPU reset: decisions 0021, 0022)
    // starts where the playhead is, not at the start of the sequence.
    const { playhead } = this.view.get();
    if (playhead > 0 && !this.closed) this.seek(playhead);
  }

  dispose(): void {
    this.closed = true;
    cancelAnimationFrame(this.frameId);
    for (const fn of this.cleanup) fn();
    this.preview.dispose();
  }

  setView(view: ViewerView, background: number): void {
    this.preview.setView(view, background);
  }

  /** The matte view: the selected clip's layer as its alpha (grey), or the picture. */
  setMatteView(on: boolean): void {
    this.matteOn = on;
    this.sendMatte();
  }

  /** The drawing layer of the first selected picture clip, or null. */
  private selectedLayer(): number | null {
    const selected = new Set(this.view.get().selection);
    const index =
      this.graph?.layers.findIndex(
        (layer) => layer.kind === "video" && layer.clips.some((c) => selected.has(c.clip)),
      ) ?? -1;
    return index < 0 ? null : index;
  }

  /**
   * The hover preview: shows item `key` on `clip` (no command, no undo step, never saved or
   * exported); null puts the picture back as the project has it.
   */
  previewEffect(target: { clip: string; key: string } | null): void {
    this.hover = target;
    this.sendOverride();
  }

  /**
   * Pack Studio (S3.6): shows an item in development on `clip` through the same override channel
   * as the hover preview (no command, no undo step, never saved or exported), with the values the
   * Studio panel has. The item reaches the renderer under its own development key, so it never
   * replaces an installed version; null takes it away and puts the picture back.
   */
  studioPreview(
    target: { clip: string; item: EffectItemData; params: Record<string, EffectParamValue> } | null,
  ): void {
    const sent = this.studioItem;
    if (!target) {
      if (this.hover?.item) this.hover = null;
      this.sendOverride();
      if (sent) this.preview.setEffectItem(sent.key, null);
      this.studioItem = null;
      return;
    }
    const key = effectDataKey(target.item);
    if (sent?.item !== target.item) {
      if (sent && sent.key !== key) this.preview.setEffectItem(sent.key, null);
      this.preview.setEffectItem(key, target.item);
      this.studioItem = { key, item: target.item };
    }
    this.hover = { clip: target.clip, key, item: target.item, params: target.params };
    this.sendOverride();
  }

  /**
   * The caption style picker's hover preview (S4.8): shows caption clip `clip` in style `key`
   * through the same override channel (no command, no undo step, never saved or exported); null
   * puts the clip's own style back. The style is a text item like any other (sent to the
   * renderer by key); one not here yet shows once its pack has loaded.
   */
  previewCaptionStyle(target: { clip: string; key: string } | null): void {
    this.captionHover = target;
    if (target && !itemLibrary.captionStyle(target.key))
      void itemLibrary.loadCaptionStyle(target.key).then(() => this.sendOverride());
    this.sendOverride();
  }

  /** The caption style the hover preview shows now, and on which clip (tests). */
  get previewingCaptionStyle(): { clip: string; key: string } | null {
    return this.captionHover;
  }

  /** The item the hover preview shows now, and on which clip (tests). */
  get previewing(): { clip: string; key: string } | null {
    return this.hover;
  }

  /**
   * The hover preview of a text animation (S4.5): shows the text clip `clip` with `use` in its
   * `slot` (no command, no undo step, never saved or exported), drawn at a moment the animation
   * is visible: 40% through an in animation, 60% through an out one, a quarter into a loop's
   * cycle. Null puts the picture back as the project has it.
   */
  previewTextAnimation(
    target: { clip: string; slot: TextAnimationSlot; use: TextAnimationUseValue } | null,
  ): void {
    this.textHover = target;
    this.sendOverride();
  }

  /** The text animation the hover preview shows now (tests). */
  get previewingText(): { clip: string; slot: TextAnimationSlot; key: string } | null {
    const h = this.textHover;
    return h
      ? { clip: h.clip, slot: h.slot, key: `${h.use.pack}/${h.use.item}@${h.use.version}` }
      : null;
  }

  private textOverride(): PreviewOverride | null {
    const hover = this.textHover;
    const graph = this.graph;
    if (!hover || !graph) return null;
    const layer = graph.layers.findIndex((l) => l.clips.some((c) => c.clip === hover.clip));
    const clip = graph.layers[layer]?.clips.find((c) => c.clip === hover.clip);
    if (!clip) return null;
    const d = Math.min(hover.use.duration, clip.duration);
    const time =
      hover.slot === "in"
        ? Math.round(d * 0.4)
        : hover.slot === "out"
          ? clip.duration - Math.round(d * 0.4)
          : Math.round(d * 0.25);
    return {
      layer,
      start: clip.start,
      end: clip.start + clip.duration,
      adjustment: false,
      text: { slot: hover.slot, use: hover.use, time: Math.min(clip.duration - 1, time) },
    };
  }

  private sendOverride(): void {
    const hover = this.hover;
    const graph = this.graph;
    let override: PreviewOverride | null = this.textOverride();
    const item = hover ? (hover.item ?? effectLibrary.get(hover.key)) : undefined;
    if (!override && hover && graph && item) {
      const layer = graph.layers.findIndex((l) => l.clips.some((c) => c.clip === hover.clip));
      const kind = graph.layers[layer]?.kind;
      const clip = graph.layers[layer]?.clips.find((c) => c.clip === hover.clip);
      if (clip && kind)
        override = {
          layer,
          start: clip.start,
          end: clip.start + clip.duration,
          adjustment: kind === "adjustment",
          use: {
            id: "preview".padEnd(16, "0"),
            pack: item.pack,
            item: item.item.id,
            version: item.version,
            hash: item.hash,
            params: hover.params ?? {},
            seed: seedOf(hover.clip),
            rate: [graph.fps[0], graph.fps[1]],
          },
        };
    }
    // The caption style picker's hover (S4.8) on a caption clip, when no effect is hovered.
    const styled = this.captionHover;
    const style = styled ? itemLibrary.captionStyle(styled.key) : undefined;
    if (!override && styled && style && graph) {
      const layer = graph.layers.findIndex((l) => l.clips.some((c) => c.clip === styled.clip));
      const clip = graph.layers[layer]?.clips.find((c) => c.clip === styled.clip);
      if (clip?.text?.caption)
        override = {
          layer,
          start: clip.start,
          end: clip.start + clip.duration,
          adjustment: false,
          caption: { key: style.key, hash: style.builtin ? "" : style.hash },
        };
    }
    const sent = JSON.stringify(override);
    if (sent === this.sentOverride) return;
    this.sentOverride = sent;
    this.preview.setPreviewEffect(override);
  }

  private sendMatte(): void {
    const layer = this.matteOn ? this.selectedLayer() : null;
    if (layer === this.matteLayer) return;
    this.matteLayer = layer;
    this.preview.setMatte(layer);
  }

  /**
   * The eyedropper: the colour of `clip`'s own picture (before its key, grade and mask) at the
   * point (x, y) of the frame (fractions from its top left), as shown at the playhead.
   */
  async pickKeyColour(
    clip: string,
    x: number,
    y: number,
  ): Promise<{ ok: true; color: string } | { ok: false; reason: string }> {
    await this.settled();
    await this.seekChain;
    if (this.view.get().playing && this.stats?.ranges.showing) {
      // The picture now comes from a rendered range; the clip's own picture is drawn at rest.
      await this.pause();
      await this.preview.seek(this.view.get().playhead);
    }
    const graph = this.graph;
    const shown =
      graph && frameAt(graph, this.view.get().playhead).layers.find((l) => l.clip === clip);
    if (!shown) return { ok: false, reason: "Put the playhead on the clip to pick its colour." };
    const color = await this.preview.pickSource(shown.layer, x, y);
    if (!color || color[3] === 0)
      return { ok: false, reason: "That point is outside the clip's picture." };
    const hex = (v: number) => v.toString(16).padStart(2, "0");
    return { ok: true, color: `#${hex(color[0])}${hex(color[1])}${hex(color[2])}` };
  }

  private sequence() {
    return this.target().sequence;
  }

  /**
   * What the viewer shows: the sequence on screen, a suggestion's copy of one (S16.2), or (source preview) a sequence made only here
   * that plays one library item on the sequence's frame grid.
   */
  private target(): { project: Project; sequence: Project["sequences"][number] | undefined } {
    const { suggestion } = this.view.get();
    const project = suggestion?.project ?? this.store.project;
    const id = suggestion?.sequence ?? this.view.get().sequence;
    const sequence = project.sequences.find((s) => s.id === id) ?? project.sequences[0];
    const source = this.view.get().source;
    if (source && sequence) {
      const preview = sourcePreview(project, source.media, sequence.fps);
      if (preview)
        return {
          project: preview.project,
          sequence: preview.project.sequences.find((s) => s.id === preview.sequence),
        };
    }
    return { project, sequence };
  }

  // --- project to engine ---

  /**
   * Gives the engine the prerendered ranges it may play. At any moment those are only ranges of
   * the edit list the engine has: before an update the ones the edit leaves alone (`keep`), after
   * it all there are for the project as it now is.
   */
  private offerRanges(keep = false): void {
    if (this.offerTimer !== null) clearTimeout(this.offerTimer);
    this.offerTimer = null;
    if (this.closed) return;
    const none = { ranges: [] as CachedRange[], frame: 0, length: 0 };
    // Looking them up takes a moment on a long timeline: only while they are in use.
    const idle = keep && !this.view.get().playing;
    const { ranges, frame, length } =
      !prerender || idle || this.view.get().source ? none : prerender.ranges();
    const name = (range: CachedRange) => `${range.key}@${range.start}`;
    const before = new Set(this.offered.map(name));
    const next = keep ? ranges.filter((range) => before.has(name(range))) : ranges;
    if (next.length === 0 && this.offered.length === 0 && frame === this.offeredFrame) return;
    if (next.length === before.size && next.every((range) => before.has(name(range)))) return;
    this.offered = next;
    this.offeredFrame = frame;
    this.preview.setRanges(next, frame, length);
  }
  private offeredFrame = 0;

  /** The ranges changed: at once while playing, else after a rest. */
  private renewRanges(): void {
    if (this.syncing || !this.loaded || this.closed) return;
    if (this.view.get().playing) return this.offerRanges();
    this.offerTimer ??= setTimeout(() => {
      this.offerTimer = null;
      // Not while an edit is being made: it would look the project over again and again.
      if (this.store.project !== this.store.committed) return this.renewRanges();
      if (!this.syncing) this.offerRanges();
    }, OFFER_MS);
  }

  /** Sends the newest edit list if it changed. Coalesces: one update in flight at a time. */
  async sync(): Promise<void> {
    if (this.closed || !this.loaded) return;
    if (this.syncing) {
      this.again = true;
      return;
    }
    this.syncing = true;
    try {
      do {
        this.again = false;
        await this.syncOnce();
      } while (this.again && !this.closed);
    } catch (error) {
      this.report(`Preview: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      this.syncing = false;
    }
    this.renewRanges();
  }

  /**
   * Resolves once the engine has everything the project says: no update in flight and nothing
   * changed since the last one (tests, before they play or compare).
   */
  async settled(): Promise<void> {
    // Packs the project just started using are fetched first (they load on demand).
    await catalogue.idle();
    for (;;) {
      // Texts' and text masks' fonts are resolved and given to the preview (they load apart from
      // the edit list; a frame read before they arrive lacks the words).
      await textFontFeed?.idle();
      // Background pictures (version 18) are read from the project folder and handed on likewise.
      await this.luts?.pictures.idle();
      while (this.syncing || !this.loaded) {
        if (this.closed) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      await this.sync();
      if (!this.syncing && !this.again) return;
    }
  }

  private async syncOnce(): Promise<void> {
    const { project, sequence } = this.target();
    if (!sequence) return;
    const fileOf = (media: string) => {
      const state = this.status.get(media);
      return state?.status === "online" && !state.unsupported ? state.file : null;
    };
    // Pictures come from the item's proxy when proxies are on and it has one (decision 0048);
    // sound always from the original. The original must be online either way.
    const pictureFileOf = (media: string) => {
      const file = fileOf(media);
      return file ? (projectProxies?.pictureFile(media) ?? file) : null;
    };
    // Footage played backwards may have a copy to read while the picture moves (decision 0052);
    // a proxy needs none.
    const copyOf = (media: string, from: number, to: number) =>
      fileOf(media) && !projectProxies?.pictureFile(media)
        ? (reverseCopies?.covering(media, from, to) ?? null)
        : null;
    // Caption styles (S4.8) are text items, sent by key; one not loaded yet starts loading here.
    captionStyles.ensure(project);
    const graph = evaluateSequence(project, sequence.id, {
      available: (media) => fileOf(media) !== null,
    });
    this.graph = graph;
    const sound = evaluateAudio(project, sequence.id, {
      available: (media) => fileOf(media) !== null,
    });
    // Hash the files too: a relinked item is a different file under the same media id. A file the
    // engine does not have yet (-1) is told from none at all: a reverse copy appears that way.
    const files = [
      ...graph.layers.flatMap((l) => l.clips.map((c) => (c.image ? null : pictureFileOf(c.media)))),
      ...sound.voices.map((v) => fileOf(v.media)),
      ...graph.layers.flatMap((l) =>
        l.clips.map((c) =>
          c.reverse === undefined
            ? null
            : (copyOf(c.media, Math.max(0, c.reverse - c.out), c.reverse - c.in)?.file ?? null),
        ),
      ),
    ];
    // Image files travel by key, not as sources: they are decoded whole, not as streams. One kept
    // by an offline or removed item is taken away once the edit list no longer names it.
    const images = new Map<string, File>();
    for (const clip of graph.layers.flatMap((l) => l.clips)) {
      const file = clip.image ? fileOf(clip.media) : null;
      if (file) images.set(mediaImageKey(clip.media), file);
    }
    for (const [key, file] of images) {
      if (this.sentImages.get(key) === file) continue;
      this.sentImages.set(key, file);
      this.preview.setImage(key, imageData(project, key, file));
    }
    const hash = `${graphHash(graph)}:${audioGraphHash(sound)}:${files.map((f) => (f ? this.indexOf(f, false) : "")).join(",")}:${this.heldOpen}`;
    if (hash === this.sentHash) return;
    const added: File[] = [];
    const indexFor = (file: File | null) => {
      if (!file) return null;
      let index = this.indexOf(file, false);
      if (index < 0) {
        index = this.indexOf(file, true);
        added.push(file);
      }
      return index;
    };
    const source = (media: string) => indexFor(fileOf(media));
    const pictureFiles = new Set<File>();
    const cuts = cutsFromGraph(
      graph,
      (media) => {
        const file = pictureFileOf(media);
        if (file) pictureFiles.add(file);
        return indexFor(file);
      },
      (media, from, to) => {
        const copy = copyOf(media, from, to);
        const index = copy && indexFor(copy.file);
        return copy && index !== null ? { source: index, start: copy.start } : null;
      },
    );
    // The mix plays the sequence's sound, every track of it (S2.4), over the same sources.
    const mix = planMix(sound, source, OUTPUT_SAMPLE_RATE);
    const held = this.heldOpen;
    // Held open (S8.4): a silent lane keeps the audio clock running to there.
    if (held > 0) {
      mix.lanes.push([{ source: -1, stream: 0, in: 0, out: held, start: 0 }]);
      mix.voices.push([]);
    }
    this.mix = mix;
    this.soundTracks = sound.tracks.map((t) => t.id);
    const started = performance.now();
    this.offerRanges(true);
    const before = this.preview.readPlayhead();
    const loaded = await this.preview.update(
      added,
      cuts,
      { width: graph.width, height: graph.height },
      graph.background,
      mix,
      Math.max(sound.duration, held),
    );
    // Applied before the refresh after `before`: the next frame on screen has the edit (1).
    if (before.playing && this.preview.readPlayhead().playing && loaded.refresh !== undefined)
      this.updateRefreshes.push(Math.max(0, loaded.refresh - before.refreshes) + 1);
    this.lastUpdateMs = performance.now() - started;
    for (const key of [...this.sentImages.keys()])
      if (!images.has(key)) {
        this.sentImages.delete(key);
        this.preview.setImage(key, null);
      }
    this.updates++;
    this.sentHash = hash;
    this.pictureFiles = [...pictureFiles];
    // Why each new source's sound cannot play, if it cannot.
    loaded.audio.forEach((result, i) => {
      const file = added[i];
      const index = file ? this.sources.get(file) : undefined;
      if (index === undefined) return;
      const reason = soundReason(result);
      if (reason) this.soundReasons.set(index, reason);
      else this.soundReasons.delete(index);
    });
    if (added.length > 0) this.showSoundProblems();
    // Layers may have moved: the matte view follows the selected clip, the hover preview its clip.
    this.sendMatte();
    this.sendOverride();
  }

  /** Dev builds and tests: the names and sizes of the files the pictures are decoded from. */
  pictureSources(): { name: string; size: number }[] {
    return this.pictureFiles.map((file) => ({ name: file.name, size: file.size }));
  }

  /** Marks each media item whose file the engine has with why its sound cannot play, or not. */
  private showSoundProblems(): void {
    for (const media of this.store.project.media) {
      const state = this.status.get(media.id);
      if (state?.status !== "online") continue;
      const index = this.sources.get(state.file);
      if (index === undefined) continue;
      this.status.setSoundProblem(media.id, this.soundReasons.get(index));
    }
  }

  private indexOf(file: File, add: boolean): number {
    const known = this.sources.get(file);
    if (known !== undefined) return known;
    if (!add) return -1;
    const index = this.sourceCount++;
    this.sources.set(file, index);
    return index;
  }

  // --- transport ---

  get duration(): number {
    return Math.max(this.graph?.duration ?? 0, this.heldOpen);
  }

  /**
   * Keeps the timeline playing until `until` (flicks) even where nothing is on it, so a recording
   * can run past its end or start on an empty one; 0 lets it end where its clips do. Resolves once
   * the engine has it.
   */
  async holdOpen(until: number): Promise<void> {
    if (this.heldOpen === until) return;
    this.heldOpen = until;
    await this.settled();
  }

  /** The preview's sound output: its context and clock are what a recording is lined up with. */
  get audio(): AudioOutput {
    return this.preview.audio;
  }

  private frame(): number {
    const sequence = this.sequence();
    return sequence ? flicksPerFrame(sequence.fps) : 1;
  }

  /** The span playback loops over: the selected clips, or the whole sequence. */
  loopRange(): { from: number; to: number } {
    const selected = new Set(this.view.get().selection);
    let from = Infinity;
    let to = -Infinity;
    for (const track of this.sequence()?.tracks ?? [])
      for (const clip of track.clips)
        if (selected.has(clip.id)) {
          from = Math.min(from, clip.start);
          to = Math.max(to, clip.start + clip.duration);
        }
    return from < to ? { from, to } : { from: 0, to: this.duration };
  }

  /**
   * Test hook: plays `seconds` from `from` and returns the mix the AudioWorklet computed (left
   * side), with the timeline sample of its first frame. Development builds only.
   */
  async captureMix(from: number, seconds: number): Promise<{ first: number; left: Float32Array }> {
    if (!import.meta.env.DEV) throw new Error("captureMix is a development hook");
    await this.settled();
    await this.pause();
    this.view.set({ playhead: from });
    const read = this.preview.audio.captureNext(seconds);
    this.play();
    let captured = read();
    for (let i = 0; i < 4 * (seconds + 10) * 10 && !captured; i++) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      captured = read();
    }
    await this.pause();
    if (!captured) throw new Error("The preview did not record the mix");
    return { first: captured.first, left: captured.left };
  }

  /**
   * Test hook (the null test): plays `seconds` from `from`, recording the mix the AudioWorklet
   * computed, then mixes the same range through the export path and compares them sample by
   * sample. Development builds only.
   */
  async compareMix(
    from: number,
    seconds: number,
  ): Promise<{ frames: number; lanes: number; maxDifference: number; peak: number }> {
    if (!import.meta.env.DEV) throw new Error("compareMix is a development hook");
    await this.settled();
    const mix = this.mix;
    if (!mix) throw new Error("Nothing to mix yet");
    await this.pause();
    this.view.set({ playhead: from });
    const read = this.preview.audio.captureNext(seconds);
    this.play();
    let preview = read();
    for (let i = 0; i < 400 && !preview; i++) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      preview = read();
    }
    await this.pause();
    if (!preview) throw new Error("The preview did not record the mix");
    const { createExporter } = await import("@renderly/engine");
    const exporter = createExporter();
    try {
      const files = [...this.sources.entries()].sort((a, b) => a[1] - b[1]).map(([file]) => file);
      const first = Math.round((from * OUTPUT_SAMPLE_RATE) / 705_600_000);
      const offset = preview.first - first;
      const frames = preview.left.length;
      const exported = await exporter.renderAudio(files, mix, from, offset + frames);
      let maxDifference = 0;
      let peak = 0;
      for (let i = 0; i < frames; i++) {
        for (const [a, b] of [
          [preview.left[i], exported.left[offset + i]],
          [preview.right[i], exported.right[offset + i]],
        ] as const) {
          maxDifference = Math.max(maxDifference, Math.abs((a ?? 0) - (b ?? 0)));
          peak = Math.max(peak, Math.abs(a ?? 0));
        }
      }
      return { frames, lanes: mix.lanes.length, maxDifference, peak };
    } finally {
      exporter.dispose();
    }
  }

  play(): void {
    // Nothing to play: nothing to draw and nothing to hear (sound alone plays on the audio clock).
    const draws = this.graph?.layers.some((layer) => layer.clips.length > 0);
    if (!draws && !this.mix?.lanes.some((lane) => lane.length > 0)) return;
    const { loop, playhead } = this.view.get();
    let from = playhead;
    if (loop) {
      const range = this.loopRange();
      if (from < range.from || from >= range.to) from = range.from;
    } else if (from >= this.duration) from = 0;
    this.startAt(from);
  }

  private startAt(from: number): void {
    // A seek still waiting to be sent would arrive after the play request and stop playback (seen
    // on slow machines, where exact seeks queue up behind each other): drop it.
    this.seekWanted = null;
    if (!this.syncing && this.loaded) this.offerRanges();
    this.started = false;
    this.startRefresh = this.preview.readPlayhead().refreshes;
    this.view.set({ playing: true, peek: null, scrubbing: false });
    this.echo(from);
    this.preview.play(from);
  }

  async pause(): Promise<void> {
    if (!this.view.get().playing) return;
    this.view.set({ playing: false });
    const time = await this.preview.pause();
    // The frame on screen starts at its source timestamp, which need not sit exactly on the
    // sequence's frame grid (container timestamps are rounded): rest on the grid.
    const frame = this.frame();
    this.echo(Math.round(time / frame) * frame);
  }

  toggle(): void {
    if (this.view.get().playing) void this.pause();
    else this.play();
  }

  /** Moves the playhead by `frames` (negative is earlier), pausing first. */
  async step(frames: number): Promise<void> {
    await this.pause();
    const frame = this.frame();
    const t = Math.round(this.view.get().playhead / frame) * frame + frames * frame;
    this.view.set({ playhead: Math.max(0, t) });
  }

  /** Jumps to the previous or next cut on any drawing layer. */
  async jump(direction: -1 | 1): Promise<void> {
    await this.pause();
    if (!this.graph) return;
    const points = [...cutPoints(this.graph), this.duration];
    const t = this.view.get().playhead;
    const target =
      direction > 0 ? points.find((p) => p > t) : [...points].reverse().find((p) => p < t);
    if (target !== undefined) this.view.set({ playhead: target });
  }

  /** Copies the engine's playhead into the view store while playing; handles the end and loops. */
  private follow(): void {
    if (!this.view.get().playing) return;
    const { time, playing } = this.preview.readPlayhead();
    if (playing) this.started = true;
    if (!this.started) {
      // The play request has not taken effect yet. If it never does (about 2 s of refreshes),
      // stop waiting so the transport does not stay in "playing".
      if (this.preview.readPlayhead().refreshes - this.startRefresh > START_TIMEOUT_REFRESHES) {
        this.view.set({ playing: false });
        this.report("Playback did not start.");
      }
      return;
    }
    if (this.view.get().loop) {
      const range = this.loopRange();
      if (time >= range.to || !playing) {
        this.startAt(range.from);
        return;
      }
    }
    if (!playing) {
      // Stopped by itself: the end of the sequence.
      this.view.set({ playing: false });
      this.echo(Math.min(time, this.duration));
      return;
    }
    if (time !== this.engineTime) this.echo(time);
  }

  private echo(t: number): void {
    this.engineTime = t;
    this.view.set({ playhead: t });
  }

  private playheadMoved(t: number): void {
    if (t === this.engineTime) return;
    this.engineTime = null;
    const { playing, scrubbing } = this.view.get();
    if (playing) this.startAt(t);
    else if (scrubbing) this.preview.scrub(t);
    else this.seek(t);
  }

  /** Shows the exact frame at `t`; only the newest of several quick requests runs. */
  private seek(t: number): void {
    const queued = this.seekWanted !== null;
    this.seekWanted = t;
    if (queued) return;
    this.seekChain = this.seekChain.then(async () => {
      const wanted = this.seekWanted;
      this.seekWanted = null;
      if (wanted === null || this.closed) return;
      try {
        await this.preview.seek(wanted);
      } catch (error) {
        this.report(`Preview: ${error instanceof Error ? error.message : String(error)}`);
      }
    });
  }

  private startScrub(): void {
    this.seekWanted = null;
    if (this.view.get().playing) void this.pause();
    this.preview.scrub(this.view.get().playhead);
  }

  private scrubTo(t: number): void {
    this.seekWanted = null;
    if (this.view.get().playing) void this.pause();
    this.peeking = true;
    this.preview.scrub(t);
  }

  private endScrub(): void {
    const { scrubbing, peek } = this.view.get();
    if (scrubbing || peek !== null) return;
    const peeked = this.peeking;
    this.peeking = false;
    void this.preview.scrubEnd().then(() => {
      if (peeked && !this.view.get().playing) this.seek(this.view.get().playhead);
    });
  }
}

/** A fixed seed for the hover preview's random, from the clip's id (FNV-1a). */
function seedOf(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return h >>> 0;
}
