// Where a pack's files come from: an in-memory map, a folder (a File System Access directory
// handle) or an archive (zip.ts). The validator reads only small files whole (manifests, shaders,
// LUTs) and only the header of images; previews and other media are never read, only sized.

export interface PackSource {
  /** Every file: its path from the pack root with "/" separators, and its size in bytes. */
  files(): Promise<ReadonlyMap<string, number>>;
  /** Reads a whole file. */
  read(path: string): Promise<Uint8Array>;
  /** Reads bytes [start, end) of a file (fewer at its end). */
  readRange(path: string, start: number, end: number): Promise<Uint8Array>;
}

/** A pack held in memory: path to bytes or text. */
export function fileMapSource(entries: Readonly<Record<string, Uint8Array | string>>): PackSource {
  const encoder = new TextEncoder();
  const files = new Map<string, Uint8Array>();
  for (const [path, data] of Object.entries(entries))
    files.set(path, typeof data === "string" ? encoder.encode(data) : data);
  const get = (path: string) => {
    const data = files.get(path);
    if (!data) throw new Error(`no file ${path}`);
    return data;
  };
  return {
    files: async () => new Map([...files].map(([path, data]) => [path, data.byteLength])),
    read: async (path) => get(path),
    readRange: async (path, start, end) => get(path).subarray(start, end),
  };
}

// The parts of the File System Access API the loader uses, so this package needs no DOM types.
export interface FileHandleLike {
  readonly kind: "file";
  readonly name: string;
  getFile(): Promise<BlobLike>;
}
export interface DirectoryHandleLike {
  readonly kind: "directory";
  readonly name: string;
  values(): AsyncIterable<FileHandleLike | DirectoryHandleLike>;
}
export interface BlobLike {
  readonly size: number;
  slice(start?: number, end?: number): { arrayBuffer(): Promise<ArrayBuffer> };
}

/** Folders and files the folder loader skips: anything starting with "." (.git, .DS_Store). */
export function isSkipped(name: string): boolean {
  return name.startsWith(".");
}

/** A pack in a folder the user picked. Files are read by range through their handles. */
export async function directorySource(root: DirectoryHandleLike): Promise<PackSource> {
  const handles = new Map<string, FileHandleLike>();
  const sizes = new Map<string, number>();
  const walk = async (dir: DirectoryHandleLike, prefix: string): Promise<void> => {
    for await (const entry of dir.values()) {
      if (isSkipped(entry.name)) continue;
      const path = prefix + entry.name;
      if (entry.kind === "directory") await walk(entry, `${path}/`);
      else {
        handles.set(path, entry);
        sizes.set(path, (await entry.getFile()).size);
      }
    }
  };
  await walk(root, "");
  const readRange = async (path: string, start: number, end: number) => {
    const handle = handles.get(path);
    if (!handle) throw new Error(`no file ${path}`);
    const file = await handle.getFile();
    return new Uint8Array(await file.slice(start, end).arrayBuffer());
  };
  return {
    files: async () => sizes,
    read: (path) => readRange(path, 0, sizes.get(path) ?? 0),
    readRange,
  };
}
