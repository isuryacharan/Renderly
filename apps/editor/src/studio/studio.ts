// Pack Studio (S3.6, spec §7.6): a developer mode inside the editor. It opens a pack folder on
// disk (its handle kept in IndexedDB, like a disk-folder project, so after a restart one click
// reconnects it), reads and validates it, and shows the pack's effects and transitions on the
// sample pictures (Studio's renderer, engine `studio.ts`) or on the selected clip (the viewer's
// override channel, `EngineLink.studioPreview`). Saving a file reloads the pack: the folder is
// watched with `FileSystemObserver` where the browser has one, else its files' sizes and
// modification times are polled every 500 ms, only while Studio is open.
//
// A pack in development stays in this session: it is never kept in the pack cache, never pinned
// and never copied into a project (`pack.ts` gives its items a development version). Studio
// sends no command, so it adds no undo step and changes nothing saved. A version that does not
// validate or compile never replaces the one shown: the last good version keeps rendering, and
// the problems are listed with their file and line.

import type { EffectParamValue } from "@renderly/core";
import {
  effectDataKey,
  type EffectItemData,
  type EffectStatus,
  type StudioChecks,
  type StudioRenderer,
} from "@renderly/engine";
import type { PackIssue } from "@renderly/packs";
import { access, recallRoot, rememberRoot } from "@renderly/storage";
import { compileProblems, folderSignature, keptValues, readPack, sampleOnly } from "./pack";

declare global {
  interface Window {
    /** Dev builds only: Pack Studio, for the end-to-end checks (they open test folders). */
    renderlyStudio?: Studio;
  }
}

/** Where the folder's handle is remembered (the IndexedDB store disk-folder projects use). */
const HANDLE_KEY = "studio:folder";
const POLL_MS = 500;

export type StudioTarget = "sample" | "clip";

export interface StudioState {
  /** The pack folder, once one is open. */
  folder: string | null;
  /** A folder is remembered but needs a click to read again (after a browser restart). */
  reconnect: boolean;
  /** The pack's id and name, from the last version that validated. */
  pack: { id: string; name: string } | null;
  /** The validator's problems with the files as they are now (errors and warnings). */
  issues: readonly PackIssue[];
  /** The shown item's newest version does not compile: why, one problem per line. */
  compile: readonly string[] | null;
  /** Items of the last version that validated (development keys). */
  items: readonly EffectItemData[];
  /** The item chosen, by key. */
  selected: string | null;
  /** The version of the chosen item on screen (the last good one). */
  shown: EffectItemData | null;
  /** Values of the chosen item's parameters (left out: the default). */
  params: Readonly<Record<string, EffectParamValue>>;
  target: StudioTarget;
  checks: StudioChecks | null;
  checking: boolean;
  /** Time per frame of the item on screen, from the runtime that draws it. */
  time: EffectStatus | null;
  /** Reloads since the folder was opened, and how the folder is watched. */
  reloads: number;
  watching: "observer" | "polling" | null;
  /** performance.now() when the folder was opened and when its item was first on screen. */
  openedAt: number | null;
  firstShownAt: number | null;
}

const INITIAL: StudioState = {
  folder: null,
  reconnect: false,
  pack: null,
  issues: [],
  compile: null,
  items: [],
  selected: null,
  shown: null,
  params: {},
  target: "sample",
  checks: null,
  checking: false,
  time: null,
  reloads: 0,
  watching: null,
  openedAt: null,
  firstShownAt: null,
};

// FileSystemObserver (Chromium) is not in TypeScript's DOM library.
interface ObserverRecord {
  type: string;
}
interface FileSystemObserverLike {
  observe(handle: FileSystemHandle, options?: { recursive?: boolean }): Promise<void>;
  disconnect(): void;
}
type ObserverConstructor = new (
  callback: (records: ObserverRecord[]) => void,
) => FileSystemObserverLike;

interface FileEntry {
  path: string;
  handle: FileSystemFileHandle;
}

async function listFiles(dir: FileSystemDirectoryHandle, prefix = ""): Promise<FileEntry[]> {
  const out: FileEntry[] = [];
  const entries = (dir as unknown as { values(): AsyncIterable<FileSystemHandle> }).values();
  for await (const entry of entries) {
    // Dot-files and folders (.git, .DS_Store) are not part of a pack, as the loader has it.
    if (entry.name.startsWith(".")) continue;
    const path = prefix + entry.name;
    if (entry.kind === "directory")
      out.push(...(await listFiles(entry as FileSystemDirectoryHandle, `${path}/`)));
    else out.push({ path, handle: entry as FileSystemFileHandle });
  }
  return out;
}

export class Studio {
  private state: StudioState = INITIAL;
  private readonly listeners = new Set<() => void>();
  private handle: FileSystemDirectoryHandle | null = null;
  private renderer: StudioRenderer | null = null;
  private signature = "";
  private reading = false;
  private again = false;
  private observer: FileSystemObserverLike | null = null;
  private poll = 0;
  private active = false;
  private sent = 0;

  get current(): StudioState {
    return this.state;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private set(patch: Partial<StudioState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  /** The item chosen, in the newest version that validated. */
  get item(): EffectItemData | null {
    return this.state.items.find((i) => effectDataKey(i) === this.state.selected) ?? null;
  }

  // --- the panel ---

  /**
   * Studio's panel is open: the folder is watched and the renderer draws. Looks for a folder
   * remembered from before (read again at once when the browser still allows it).
   */
  async activate(): Promise<void> {
    if (this.active) return;
    this.active = true;
    if (this.handle) {
      this.watch();
      await this.reload();
      return;
    }
    const remembered = await recallRoot(HANDLE_KEY).catch(() => null);
    if (!remembered || !this.active || this.handle) return;
    if ((await access(remembered, false, "read")) === "granted") await this.use(remembered);
    else {
      this.handle = remembered;
      this.set({ folder: remembered.name, reconnect: true });
    }
  }

  /** The panel closed: nothing is watched or drawn until it opens again. */
  deactivate(): void {
    this.active = false;
    this.unwatch();
  }

  /** The panel's renderer (its canvas), or null when the panel goes away. */
  attach(renderer: StudioRenderer | null): void {
    this.renderer = renderer;
    if (!renderer) return;
    renderer.onChecks((checks) => this.set({ checks, checking: false }));
    renderer.onTimes((effects) => {
      if (this.state.target !== "sample") return;
      const key = this.state.selected;
      this.set({ time: effects.find((e) => e.key === key) ?? null });
    });
    renderer.setPlaying(this.state.target === "sample");
    void this.show();
  }

  // --- the folder ---

  /** Asks for a pack folder (needs a user gesture). */
  async pickFolder(): Promise<void> {
    const picker = (
      globalThis as { showDirectoryPicker?: (o: object) => Promise<FileSystemDirectoryHandle> }
    ).showDirectoryPicker;
    if (!picker) throw new Error("This browser cannot open folders on disk.");
    const handle = await picker.call(globalThis, { id: "renderly-pack-studio", mode: "read" });
    await this.open(handle);
  }

  /** Opens a pack folder (from the picker, or a test's folder in browser storage). */
  async open(handle: FileSystemDirectoryHandle): Promise<void> {
    await rememberRoot(HANDLE_KEY, handle).catch(() => undefined);
    await this.use(handle);
  }

  /** Asks the browser again for the remembered folder (after a restart; a user gesture). */
  async reconnect(): Promise<void> {
    const handle = this.handle;
    if (!handle) return;
    if ((await access(handle, true, "read")) === "granted") await this.use(handle);
  }

  private async use(handle: FileSystemDirectoryHandle): Promise<void> {
    this.unwatch();
    this.handle = handle;
    this.signature = "";
    this.set({
      ...INITIAL,
      target: this.state.target,
      folder: handle.name,
      openedAt: performance.now(),
    });
    if (this.active) this.watch();
    await this.reload();
  }

  private watch(): void {
    const handle = this.handle;
    if (!handle || this.observer || this.poll) return;
    const Observer = (globalThis as { FileSystemObserver?: ObserverConstructor })
      .FileSystemObserver;
    const polling = () => {
      this.poll = window.setInterval(() => void this.reload(), POLL_MS);
      this.set({ watching: "polling" });
    };
    if (!Observer) return polling();
    try {
      const observer = new Observer(() => void this.reload());
      this.observer = observer;
      observer.observe(handle, { recursive: true }).then(
        () => this.set({ watching: "observer" }),
        () => {
          observer.disconnect();
          if (this.observer === observer) this.observer = null;
          if (this.active && this.handle === handle) polling();
        },
      );
    } catch {
      this.observer = null;
      polling();
    }
  }

  private unwatch(): void {
    this.observer?.disconnect();
    this.observer = null;
    clearInterval(this.poll);
    this.poll = 0;
    this.set({ watching: null });
  }

  /**
   * Reads the folder again when its files changed (or always, with `force`): validates it, and
   * shows the new version of the chosen item when it compiles. One read at a time.
   */
  async reload(force = false): Promise<void> {
    if (this.reading) {
      this.again = true;
      return;
    }
    this.reading = true;
    try {
      do {
        this.again = false;
        await this.readOnce(force);
        force = false;
      } while (this.again);
    } finally {
      this.reading = false;
    }
  }

  private async readOnce(force: boolean): Promise<void> {
    const handle = this.handle;
    if (!handle || this.state.reconnect) return;
    let entries: FileEntry[];
    let files: File[];
    try {
      entries = await listFiles(handle);
      files = await Promise.all(entries.map((e) => e.handle.getFile()));
    } catch (error) {
      this.set({
        issues: [
          {
            file: handle.name,
            path: "",
            message: error instanceof Error ? error.message : String(error),
            severity: "error",
          },
        ],
      });
      return;
    }
    const signature = folderSignature(
      entries.map((e, i) => ({
        path: e.path,
        size: files[i]?.size ?? 0,
        modified: files[i]?.lastModified ?? 0,
      })),
    );
    if (!force && signature === this.signature) return;
    this.signature = signature;
    // Packs are small (manifests, shaders, a few images): read whole, as the validator does.
    const bytes: Record<string, Uint8Array> = {};
    await Promise.all(
      entries.map(async (e, i) => {
        const file = files[i];
        if (file) bytes[e.path] = new Uint8Array(await file.arrayBuffer());
      }),
    );
    if (this.handle !== handle) return;
    const read = await readPack(bytes);
    const reloads = this.state.reloads + 1;
    if (!read.ok) {
      // The last good version keeps rendering.
      this.set({ issues: read.issues, reloads });
      return;
    }
    const keys = read.items.map(effectDataKey);
    const selected =
      this.state.selected && keys.includes(this.state.selected)
        ? this.state.selected
        : (keys[0] ?? null);
    const before = this.item;
    const next = read.items.find((i) => effectDataKey(i) === selected);
    const params =
      next && before && effectDataKey(before) === selected
        ? keptValues(next.item.params, this.state.params)
        : selected === this.state.selected
          ? this.state.params
          : {};
    this.set({
      pack: { id: read.id, name: read.name },
      issues: read.issues,
      items: read.items,
      selected,
      params,
      reloads,
    });
    await this.show();
  }

  // --- what is shown ---

  /** Chooses another item of the pack. */
  select(key: string): void {
    if (key === this.state.selected) return;
    this.set({ selected: key, params: {}, shown: null, compile: null, checks: null, time: null });
    void this.show();
  }

  /** Sets a parameter's value (Studio's own, never a project's). */
  setParam(key: string, value: EffectParamValue): void {
    this.set({ params: { ...this.state.params, [key]: value } });
    this.renderer?.setParams(this.state.params);
  }

  setTarget(target: StudioTarget): void {
    this.set({ target, time: null });
    // The sample is not drawn while the item shows on a clip.
    this.renderer?.setPlaying(target === "sample");
  }

  /** Runs the checks again on the item shown. */
  async runChecks(): Promise<void> {
    const renderer = this.renderer;
    if (!renderer || !this.state.shown) return;
    this.set({ checking: true });
    const checks = await renderer.check();
    this.set({ checks, checking: false });
  }

  /** Frame `frame` of the item shown on the sample, read back (tests; null with nothing shown). */
  async read(frame: number): Promise<Uint8Array | null> {
    return (await this.renderer?.read(frame)) ?? null;
  }

  /** Hands the chosen item's newest version to the renderer; it replaces the one shown if it compiles. */
  private async show(): Promise<void> {
    const item = this.item;
    const renderer = this.renderer;
    if (!item || !renderer) return;
    const id = ++this.sent;
    this.set({ checking: true });
    const result = await renderer.setItem(item, this.state.params);
    if (id !== this.sent || this.renderer !== renderer) return;
    if (!result.ok) {
      this.set({ compile: compileProblems(result.message), checking: false });
      return;
    }
    // Transitions show on the two sample pictures only, generators over the first.
    if (sampleOnly(item) && this.state.target === "clip") this.setTarget("sample");
    this.set({
      shown: item,
      compile: null,
      firstShownAt: this.state.firstShownAt ?? performance.now(),
    });
  }
}

/** The app's one Pack Studio (it keeps its folder while the editor is open). */
export const studio = new Studio();
if (import.meta.env.DEV && typeof window !== "undefined") window.renderlyStudio = studio;
