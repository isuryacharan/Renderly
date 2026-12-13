// The open project's packs (S3.5, spec §7.5). Every pack the project pins (`id@version` and a
// content hash, in its `packs` list) is found on the first shelf that has a copy whose files hash
// to the pin: the project's own `packs/` folder, then this browser's pack cache, then the app's
// own packs (the catalogue, for the example packs), then the store (not built yet: it says so). A
// pack found elsewhere is copied into the project folder at once, so a project is self-contained
// from the moment it first uses a pack, and a copied project folder opens and renders the same
// anywhere, offline.
//
// The app's own packs (`builtin.*`) are never pinned; the packs of the effects and transitions
// the project uses are loaded from the catalogue (once, then from the pack cache) as soon as the
// project names them, so the renderer has them (packs load on demand, 2026-11-30).
//
// A pack found nowhere is missing: its effects are passed through (the clip draws without them),
// the inspector shows a "Missing" badge with the reasons, and its stored values stay exactly as
// they were. "Download again" (`effects.redownload`) tries the shelves once more. Installing a
// newer version changes no clip; "update this clip" (`effects.updateClip`) does, as one undo step.

import type { Project, ProjectStore } from "@renderly/core";
import { effectDataKey, loadEffectPack, type EffectItemData } from "@renderly/engine";
import {
  creditFromManifest,
  fileMapSource,
  validatePack,
  type Credit,
  mapEffectValues,
  pinKey,
  resolvePack,
  savePack,
  unavailableStore,
  type PackFiles,
  type PackPin,
  type PackShelf,
} from "@renderly/packs";
import { projectPackShelf, type Dir } from "@renderly/storage";
import type { EffectLibrary } from "./library";
import { catalogue } from "./catalogue";
import { transitionLibrary } from "./transitions";
import { itemLibrary } from "../items/library";

/** The app's own packs (`id@version`) the project's effects and transitions use. */
export function builtinPacksUsed(project: {
  sequences: readonly {
    tracks: readonly {
      clips: readonly {
        components: readonly unknown[];
        sticker?: { pack: string; version: string } | undefined;
      }[];
    }[];
  }[];
}): Set<string> {
  const out = new Set<string>();
  for (const sequence of project.sequences)
    for (const track of sequence.tracks)
      for (const clip of track.clips) {
        // A sticker of the app's own (S3.10).
        if (clip.sticker?.pack.startsWith("builtin."))
          out.add(`${clip.sticker.pack}@${clip.sticker.version}`);
        for (const c of clip.components as { type: string; pack?: string; version?: string }[]) {
          // A text's animation slots naming the app's own text animations (S4.5).
          if (c.type === "textAnimation")
            for (const slot of ["in", "out", "loop"]) {
              const use = (c as unknown as Record<string, { pack?: string; version?: string }>)[
                slot
              ];
              if (use?.pack?.startsWith("builtin.") && use.version)
                out.add(`${use.pack}@${use.version}`);
            }
          if (
            (c.type === "effect" || c.type === "generator" || c.type === "transitionOut") &&
            c.pack?.startsWith("builtin.") &&
            c.version
          )
            out.add(`${c.pack}@${c.version}`);
        }
      }
  return out;
}

export type PinState =
  { state: "resolving" } | { state: "ok"; from: string } | { state: "missing"; reasons: string[] };

interface EffectFields {
  type: string;
  id: string;
  pack: string;
  item: string;
  version: string;
  params?: Record<string, unknown>;
  keys?: Record<string, { t: number; v: unknown }[]>;
}

declare global {
  interface Window {
    /** Dev builds only: the open project's packs, for the end-to-end checks. */
    renderlyProjectPacks?: ProjectPacks;
  }
}

export class ProjectPacks {
  private readonly states = new Map<string, PinState>();
  private readonly items = new Map<string, EffectItemData[]>();
  /** What each resolved pack asks to be credited with (the attributions panel, S3.8). */
  private readonly creditsByPin = new Map<string, Credit>();
  /** Packs found elsewhere that still need copying into the project folder (read-only tabs). */
  private readonly uncopied = new Map<string, { pin: PackPin; files: PackFiles }>();
  private readonly running = new Set<Promise<void>>();
  private readonly listeners = new Set<() => void>();
  private readonly projectShelf: PackShelf;
  private pins: readonly PackPin[] = [];
  private sequences: unknown = null;
  /** The app's own packs already asked for. */
  private readonly builtins = new Set<string>();
  private readonly stops: (() => void)[] = [];

  constructor(
    dir: Dir,
    private readonly store: ProjectStore,
    private readonly library: EffectLibrary,
    /** Whether this tab may write the project folder (the writer). */
    private readonly writable: () => boolean,
    private readonly packStore: PackShelf = unavailableStore,
  ) {
    this.projectShelf = projectPackShelf(dir);
    this.stops.push(store.subscribe(() => this.sync()));
    // A pack installed while the project misses it: try again.
    this.stops.push(
      library.subscribe(() => {
        for (const pin of this.missing()) if (library.has(pin)) this.resolve(pin);
      }),
    );
    this.sync();
  }

  /** Follows the project's pins; also copies what a read-only tab could not, once it may write. */
  sync(): void {
    const project = this.store.project;
    if (project.sequences !== this.sequences) {
      this.sequences = project.sequences;
      this.loadBuiltins(project);
    }
    const pins = this.store.project.packs;
    if (pins !== this.pins) {
      this.pins = pins;
      const keys = new Set(pins.map(pinKey));
      for (const key of [...this.states.keys()])
        if (!keys.has(key)) {
          this.states.delete(key);
          this.items.delete(key);
          this.uncopied.delete(key);
        }
      for (const pin of pins) if (!this.states.has(pinKey(pin))) this.resolve(pin);
      this.publish();
    }
    if (this.uncopied.size > 0 && this.writable())
      for (const [key, { pin, files }] of [...this.uncopied]) {
        this.uncopied.delete(key);
        this.track(this.copy(pin, files));
      }
  }

  /** Starts loading the app's own packs `project` uses (the open one, or a suggestion's copy). */
  loadBuiltins(project: Project): void {
    for (const key of builtinPacksUsed(project)) {
      if (this.builtins.has(key)) continue;
      this.builtins.add(key);
      const [id = "", version = ""] = key.split("@");
      this.track(
        this.library.loadPack(id, version).then((reasons) => {
          if (!reasons) return;
          this.builtins.delete(key); // asked for again on the next change
          console.warn(`${key} could not be loaded: ${reasons.join("; ")}`);
        }),
      );
    }
  }

  private track(job: Promise<void>): void {
    this.running.add(job);
    catalogue.track(job);
    void job.finally(() => this.running.delete(job));
  }

  private resolve(pin: PackPin): void {
    const key = pinKey(pin);
    this.states.set(key, { state: "resolving" });
    this.track(
      (async () => {
        await this.library.ready;
        const found = await resolvePack(pin, [
          this.projectShelf,
          this.library.cacheShelf,
          this.library.appShelf,
          this.packStore,
        ]);
        if (!this.pins.some((p) => pinKey(p) === key)) return; // no longer used
        if (!found.ok) {
          this.states.set(key, { state: "missing", reasons: found.reasons });
          this.items.delete(key);
        } else {
          const loaded = await loadEffectPack(found.files);
          if (!loaded.ok) {
            this.states.set(key, { state: "missing", reasons: loaded.problems });
            this.items.delete(key);
          } else {
            this.items.set(key, loaded.items);
            this.states.set(key, { state: "ok", from: found.from });
            const validated = await validatePack(fileMapSource(found.files));
            if (validated.ok)
              this.creditsByPin.set(
                key,
                creditFromManifest(validated.pack.manifest, validated.pack.items),
              );
            // Its transitions too (an example transition pack the project pins).
            await transitionLibrary.install(found.files);
            // Its stickers and presets (S3.10): a sticker clip draws from the pinned copy.
            await itemLibrary.install(found.files);
            if (found.from === "app") await this.library.keep(pin, found.files);
            if (found.from !== "project") {
              if (this.writable()) await this.copy(pin, found.files);
              else this.uncopied.set(key, { pin, files: found.files });
            }
          }
        }
        this.publish();
      })(),
    );
  }

  /** Copies a pack into the project folder; a failure leaves it to be found elsewhere next time. */
  private async copy(pin: PackPin, files: PackFiles): Promise<void> {
    try {
      await savePack(this.projectShelf, pin, files);
    } catch (error) {
      console.warn(`Could not copy ${pin.id}@${pin.version} into the project folder`, error);
    }
  }

  private publish(): void {
    const pinned = new Map<string, EffectItemData>();
    for (const list of this.items.values())
      for (const item of list) pinned.set(effectDataKey(item), item);
    this.library.setProject(this.pins, pinned);
    for (const listener of this.listeners) listener();
  }

  /** Where a pinned pack stands: being looked for, found (and where), or missing (and why). */
  stateOf(pack: string, version: string): PinState | undefined {
    const pin = this.pins.find((p) => p.id === pack && p.version === version);
    return pin && this.states.get(pinKey(pin));
  }

  whyMissing(pack: string, version: string): readonly string[] | undefined {
    const state = this.stateOf(pack, version);
    return state?.state === "missing" ? state.reasons : undefined;
  }

  /** The credits of the pinned packs found (from their own files). */
  credits(): Credit[] {
    return this.pins.flatMap((pin) => this.creditsByPin.get(pinKey(pin)) ?? []);
  }

  /** Pinned packs found nowhere. */
  missing(): PackPin[] {
    return this.pins.filter((p) => this.states.get(pinKey(p))?.state === "missing");
  }

  /** Resolves when every pack being looked for or copied is done. */
  async settled(): Promise<void> {
    while (this.running.size > 0) await Promise.allSettled([...this.running]);
  }

  /**
   * "Download again": looks for every missing pack once more (project folder, cache, store).
   * Returns a message for each one still missing.
   */
  async retry(): Promise<string[]> {
    for (const pin of this.missing()) this.resolve(pin);
    await this.settled();
    return this.missing().map((pin) => {
      const state = this.states.get(pinKey(pin));
      const reasons = state?.state === "missing" ? state.reasons : [];
      return `${pin.id} ${pin.version} is still missing: ${reasons.join("; ")}. Its effects keep their settings and draw nothing until it is back.`;
    });
  }

  /**
   * "Update this clip": moves one effect to the newest installed version of its item, mapping its
   * stored values by parameter key. Returns why it could not, or null.
   */
  updateClip(clipId: string, effectId: string): string | null {
    const clip = this.store.project.sequences
      .flatMap((s) => s.tracks)
      .flatMap((t) => t.clips)
      .find((c) => c.id === clipId);
    const effect = (clip?.components as EffectFields[] | undefined)?.find(
      (c) => (c.type === "effect" || c.type === "generator") && c.id === effectId,
    );
    if (!clip || !effect) return "That effect is no longer on the clip";
    const next = this.library.newer(effect.pack, effect.item, effect.version);
    if (!next) return `No newer version of ${effect.pack} is installed`;
    const mapped = mapEffectValues(next.item.params, {
      params: effect.params ?? {},
      keys: effect.keys,
    });
    const result = this.store.dispatch({
      type: "effect.update",
      payload: {
        clip: clipId,
        id: effectId,
        version: next.version,
        hash: next.hash,
        params: mapped.params,
        keys: mapped.keys,
      },
    });
    return result.ok ? null : result.error.message;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  dispose(): void {
    for (const stop of this.stops) stop();
    this.listeners.clear();
    this.library.setProject([], new Map());
  }
}
