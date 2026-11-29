// The project's colour lookup tables (S2.6), read from its luts/ folder and parsed once. The engine
// link gives each to the renderer as it arrives; import writes the file, then records it with
// `lut.add`, so a LUT is on disk before any clip can name it.

import { createId, type ProjectLut, type ProjectStore } from "@renderly/core";
import { parseCube, type LutData } from "@renderly/engine";
import { readLut, saveLut, type Dir } from "@renderly/storage";

export class ProjectLuts {
  private readonly loaded = new Map<string, LutData>();
  private readonly loading = new Set<string>();
  private readonly failed = new Map<string, string>();
  private readonly listeners = new Set<() => void>();
  private readonly stop: () => void;

  constructor(
    private readonly dir: Dir,
    private readonly store: ProjectStore,
  ) {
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
    const text = await file.text();
    const parsed = parseCube(text);
    if (!parsed.ok) return { ok: false, reason: `${file.name}: ${parsed.reason}` };
    const id = createId();
    const path = await saveLut(this.dir, id, text);
    this.loaded.set(id, parsed.lut);
    const name = parsed.title?.trim() || file.name.replace(/\.cube$/i, "") || "LUT";
    const result = this.store.dispatch({
      type: "lut.add",
      payload: { id, name, size: parsed.lut.size, file: path },
    });
    if (!result.ok) {
      this.loaded.delete(id);
      return { ok: false, reason: result.error.message };
    }
    this.changed();
    return { ok: true, id };
  }

  dispose(): void {
    this.stop();
    this.listeners.clear();
  }
}
