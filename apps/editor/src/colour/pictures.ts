// The pictures the project's sequences use as backgrounds (schema version 18), read from its
// images/ folder once each. The engine link gives each to the renderer as it arrives and export
// snapshots take them, as for LUTs. Choosing a picture copies the file into images/ first, so it is
// on disk before a background can name it.

import { createId, type ProjectImage, type ProjectStore } from "@renderly/core";
import { backgroundImageMime, type BackgroundImageData } from "@renderly/engine";
import { readImage, saveImage, type Dir } from "@renderly/storage";

/** The largest picture file a background takes (bytes). */
export const MAX_PICTURE_BYTES = 64 * 1024 * 1024;

export class ProjectPictures {
  private readonly loaded = new Map<string, BackgroundImageData>();
  private readonly loading = new Set<string>();
  private readonly failed = new Map<string, string>();
  /** Pictures added in this session: kept, as undo may name them again. */
  private readonly added = new Set<string>();
  private readonly listeners = new Set<() => void>();
  private readonly stop: () => void;

  constructor(
    private readonly dir: Dir,
    private readonly store: ProjectStore,
  ) {
    this.stop = store.subscribe(() => this.sync());
    this.sync();
  }

  /** The picture at `file` (images/<name>), once read. */
  get(file: string): BackgroundImageData | undefined {
    return this.loaded.get(file);
  }

  /** Why a picture could not be read, if it could not. */
  problem(file: string): string | undefined {
    return this.failed.get(file);
  }

  /** Every picture read so far, by file. */
  all(): ReadonlyMap<string, BackgroundImageData> {
    return this.loaded;
  }

  /** Calls `listener` when a picture has been read or forgotten. */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }

  /** The pictures the project's backgrounds name. */
  private named(): Set<string> {
    const files = new Set<string>();
    for (const sequence of this.store.project.sequences) {
      const image = sequence.background.image;
      if (image) files.add(image.file);
    }
    return files;
  }

  private sync(): void {
    const named = this.named();
    let forgot = false;
    for (const file of [...this.loaded.keys()])
      if (!named.has(file) && !this.added.has(file)) {
        this.loaded.delete(file);
        forgot = true;
      }
    if (forgot) this.changed();
    for (const file of named)
      if (!this.loaded.has(file) && !this.loading.has(file) && !this.failed.has(file)) {
        const done = this.load(file);
        this.reads.add(done);
        const forget = () => void this.reads.delete(done);
        done.then(forget, forget);
      }
  }

  private readonly reads = new Set<Promise<void>>();

  /** Resolves once every picture the project names has been read (or failed) and handed on. */
  async idle(): Promise<void> {
    this.sync();
    while (this.reads.size > 0) {
      await Promise.all([...this.reads].map((read) => read.catch(() => undefined)));
      this.sync();
    }
  }

  private async load(file: string): Promise<void> {
    this.loading.add(file);
    try {
      const mime = backgroundImageMime(file);
      const bytes = mime ? await readImage(this.dir, file) : null;
      if (!mime || !bytes) {
        this.failed.set(file, `${file} is missing from the project folder`);
        return;
      }
      this.loaded.set(file, { file, bytes, mime });
      this.changed();
    } finally {
      this.loading.delete(file);
    }
  }

  /**
   * Copies a picture file into the project's images/ folder under a new name, without naming it
   * anywhere: the caller sets the background with the returned record. Refuses files that are not
   * pictures a background takes, or too large.
   */
  async add(
    file: File,
  ): Promise<{ ok: true; image: ProjectImage } | { ok: false; reason: string }> {
    const mime = backgroundImageMime(file.name);
    if (!mime)
      return {
        ok: false,
        reason: `${file.name} is not a PNG, JPEG, WebP, GIF, BMP or AVIF picture`,
      };
    if (file.size > MAX_PICTURE_BYTES)
      return { ok: false, reason: `${file.name} is larger than 64 MB` };
    const extension = file.name.split(".").pop()?.toLowerCase() ?? "png";
    const path = await saveImage(this.dir, `${createId()}.${extension}`, file);
    const bytes = new Uint8Array(await file.arrayBuffer());
    this.added.add(path);
    this.loaded.set(path, { file: path, bytes, mime });
    // The engine link hands it to the renderer now, before the background names it.
    this.changed();
    const name = file.name.slice(0, 256) || "Picture";
    return { ok: true, image: { file: path, name } };
  }

  dispose(): void {
    this.stop();
    this.listeners.clear();
  }
}
