// Downloaded models in this browser's private storage (OPFS), shared by every project:
//
//   ai-models/<model id>/<content hash, URL-safe>/<files as in the catalogue>
//                                                /complete.json   written last
//
// A copy counts only once complete.json is there and names the same hash, so a download that
// stopped half way (closed tab, cancel, failure) is never used, and is removed when next seen.
// Every file is hashed as it streams in and refused when its size or SHA-256 differs from the
// catalogue's: what runs is exactly the reviewed copy.

import { fileUrl, modelHash, modelSize, type SpeechModel } from "./catalogue";
import { Sha256 } from "./sha256";

export type Dir = FileSystemDirectoryHandle;

const ROOT = "ai-models";
const COMPLETE = "complete.json";

/** The hash as a folder name. */
const folderOf = (hash: string) => hash.replace(/[^A-Za-z0-9-]/g, "_");

const isNotFound = (error: unknown) =>
  error instanceof DOMException &&
  (error.name === "NotFoundError" || error.name === "TypeMismatchError");

async function child(dir: Dir, name: string, create: boolean): Promise<Dir | null> {
  try {
    return await dir.getDirectoryHandle(name, { create });
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}

async function removeEntry(dir: Dir, name: string): Promise<void> {
  try {
    await dir.removeEntry(name, { recursive: true });
  } catch (error) {
    if (!isNotFound(error)) throw error;
  }
}

/** The models root in this browser's storage. */
export async function modelsRoot(): Promise<Dir> {
  return (await navigator.storage.getDirectory()).getDirectoryHandle(ROOT, { create: true });
}

/** The folder of a complete copy of `model`, or null. */
export async function installedCopy(root: Dir, model: SpeechModel): Promise<Dir | null> {
  const hash = await modelHash(model);
  const dir = await child(root, model.id, false);
  const copy = dir && (await child(dir, folderOf(hash), false));
  if (!copy) return null;
  try {
    const marker = JSON.parse(
      await (await (await copy.getFileHandle(COMPLETE)).getFile()).text(),
    ) as { hash?: string };
    return marker.hash === hash ? copy : null;
  } catch {
    return null;
  }
}

/** Removes every copy of `model` (complete or not). */
export async function removeModel(root: Dir, id: string): Promise<void> {
  await removeEntry(root, id);
}

/**
 * Removes what is not a complete copy of a catalogue model: half-finished downloads, other
 * versions, models no longer offered. Returns the ids of the models that are installed.
 */
export async function tidyModels(root: Dir, models: readonly SpeechModel[]): Promise<Set<string>> {
  const installed = new Set<string>();
  for await (const entry of root.values()) {
    const model = models.find((m) => m.id === entry.name);
    if (entry.kind !== "directory" || !model) {
      await removeEntry(root, entry.name);
      continue;
    }
    const keep = await installedCopy(root, model);
    for await (const copy of (entry as Dir).values())
      if (copy.name !== keep?.name) await removeEntry(entry as Dir, copy.name);
    if (keep) installed.add(model.id);
  }
  return installed;
}

/** Opens one of a complete copy's files. */
export async function modelFile(copy: Dir, path: string): Promise<File> {
  let dir = copy;
  const parts = path.split("/");
  for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part);
  return (await dir.getFileHandle(parts.at(-1) as string)).getFile();
}

export interface DownloadProgress {
  done: number;
  total: number;
  file: string;
}

export class ModelIntegrityError extends Error {}

/**
 * Downloads `model` from `source` into `root`, checking every file, and marks the copy complete.
 * On failure or abort the half-written copy is removed and the error rethrown.
 */
export async function downloadModel(
  root: Dir,
  model: SpeechModel,
  source: string,
  options: {
    signal?: AbortSignal;
    report?: (progress: DownloadProgress) => void;
    fetch?: typeof fetch;
  } = {},
): Promise<void> {
  const get = options.fetch ?? fetch;
  const hash = await modelHash(model);
  const total = modelSize(model);
  const modelDir = (await child(root, model.id, true)) as Dir;
  // Only one copy is kept: older ones go before the new one is written.
  for await (const old of modelDir.values()) await removeEntry(modelDir, old.name);
  const copy = (await child(modelDir, folderOf(hash), true)) as Dir;
  let done = 0;
  try {
    for (const file of model.files) {
      options.signal?.throwIfAborted();
      const url = fileUrl(source, model, file.path);
      const response = await get(url, options.signal ? { signal: options.signal } : {});
      if (!response.ok || !response.body)
        throw new Error(`Could not download ${file.path}: the server answered ${response.status}`);
      let dir = copy;
      const parts = file.path.split("/");
      for (const part of parts.slice(0, -1)) dir = (await child(dir, part, true)) as Dir;
      const writable = await (
        await dir.getFileHandle(parts.at(-1) as string, { create: true })
      ).createWritable();
      const sha = new Sha256();
      let size = 0;
      try {
        const reader = response.body.getReader();
        for (;;) {
          const { value, done: end } = await reader.read();
          if (end) break;
          size += value.length;
          if (size > file.size)
            throw new ModelIntegrityError(`${file.path} is larger than the catalogue says`);
          sha.update(value);
          await writable.write(value as Uint8Array<ArrayBuffer>);
          done += value.length;
          options.report?.({ done, total, file: file.path });
        }
        await writable.close();
      } catch (error) {
        await writable.abort().catch(() => undefined);
        throw error;
      }
      const digest = sha.hex();
      if (size !== file.size || digest !== file.sha256)
        throw new ModelIntegrityError(
          `${file.path} is not the reviewed copy (size ${size}, SHA-256 ${digest})`,
        );
    }
    const marker = await (await copy.getFileHandle(COMPLETE, { create: true })).createWritable();
    await marker.write(JSON.stringify({ id: model.id, hash, files: model.files }));
    await marker.close();
  } catch (error) {
    await removeEntry(modelDir, folderOf(hash)).catch(() => undefined);
    throw error;
  }
}
