// The project's colour lookup tables (S2.6), read from its luts/ folder and parsed once. The engine
// link gives each to the renderer as it arrives; import writes the file, then records it with
// `lut.add`, so a LUT is on disk before any clip can name it.

import { createId, type ProjectLut, type ProjectStore } from "@renderly/core";
import { parseCube, type LutData } from "@renderly/engine";
import { readLut, saveLut, type Dir } from "@renderly/storage";
import { ProjectPictures } from "./pictures";

export class ProjectLuts {
  private readonly loaded = new Map<string, LutData>();
  private readonly loading = new Set<string>();
  private readonly failed = new Map<string, string>();
  private readonly listeners = new Set<() => void>();
  private readonly stop: () => void;
  /**
   * The pictures of the project's picture backgrounds (version 18): files in the project folder
   * the renderer needs, like LUTs, so they travel with them.
   */
  readonly pictures: ProjectPictures;

  constructor(
    private readonly dir: Dir,
    private readonly store: ProjectStore,
  ) {
    this.pictures = new ProjectPictures(dir, store);
    this.stop = store.subscribe(() => this.sync());
    this.sync();
  }

  /** The parsed LUT, once read. */
  get(id: string): LutData | undefined {
    return this.loaded.get(id);
  }

  /** Why a LUT could not be read, if it could not. */
  problem(id: string): string | undefined {
    return this.failed.get(id);
  }

  /** Every LUT read so far, by id. */
  all(): ReadonlyMap<string, LutData> {
    return this.loaded;
  }

  /** Calls `listener` when a LUT has been read or forgotten. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }

  private sync(): void {
    const listed = new Map(this.store.project.luts.map((l) => [l.id, l]));
    let forgot = false;
    for (const id of [...this.loaded.keys()])
      if (!listed.has(id)) {
        this.loaded.delete(id);
        forgot = true;
      }
    if (forgot) this.changed();
    for (const lut of listed.values())
      if (!this.loaded.has(lut.id) && !this.loading.has(lut.id) && !this.failed.has(lut.id))
        void this.load(lut);
  }

  private async load(lut: ProjectLut): Promise<void> {
    this.loading.add(lut.id);
    try {
      const text = await readLut(this.dir, lut.file);
      if (text === null) {
        this.failed.set(lut.id, `${lut.file} is missing from the project folder`);
        return;
      }
      const parsed = parseCube(text);
      if (!parsed.ok) this.failed.set(lut.id, parsed.reason);
      else this.loaded.set(lut.id, parsed.lut);
      this.changed();
    } finally {
      this.loading.delete(lut.id);
    }
  }

  /**
   * Imports a `.cube` file: checks it, writes it into the project and adds it. Returns the new
   * LUT's id, or a reason it was refused.
   */
  async import(file: File): Promise<{ ok: true; id: string } | { ok: false; reason: string }> {
    const written = await this.write(await file.text(), file.name.replace(/\.cube$/i, ""));
    if (!written.ok) return { ok: false, reason: `${file.name}: ${written.reason}` };
    const result = this.store.dispatch({ type: "lut.add", payload: written.lut });
    if (!result.ok) {
      this.loaded.delete(written.lut.id);
      return { ok: false, reason: result.error.message };
    }
    this.changed();
    return { ok: true, id: written.lut.id };
  }

  /**
   * Checks `.cube` text and writes it into the project's luts/ folder under a new id, without
   * adding it: the caller dispatches `lut.add` with the returned record (with other commands in
   * one undo step, if it likes). The file is on disk before any clip can name it.
   */
  async write(
    text: string,
    fallbackName: string,
  ): Promise<{ ok: true; lut: ProjectLut } | { ok: false; reason: string }> {
    const parsed = parseCube(text);
    if (!parsed.ok) return { ok: false, reason: parsed.reason };
    const id = createId();
    const file = await saveLut(this.dir, id, text);
    this.loaded.set(id, parsed.lut);
    // The engine link hands it to the renderer now, before a clip names it.
    this.changed();
    const name = parsed.title?.trim() || fallbackName || "LUT";
    return { ok: true, lut: { id, name, size: parsed.lut.size, file } };
  }

  dispose(): void {
    this.pictures.dispose();
    this.stop();
    this.listeners.clear();
  }
}
