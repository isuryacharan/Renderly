// A project as one file (S15.2, decision 0063): a zip holding the project, its media, fonts, packs,
// LUTs and background pictures, so it can move to another computer. It is an ordinary zip any
// system can open; what makes it a project file is `renderly-archive.json`, which lists every
// file with its size and digest, and what could not be put in.
//
// - Nothing is read whole: files go through in pieces, however large.
// - Linked media is copied in, so in the archive (and after importing) it belongs to the project.
// - An import is checked before and while it is written: names, sizes, checksums, digests and the
//   project itself. A failure or a cancel removes what was written. The project shows on the home
//   screen only once it is complete, as its meta file is written last.

import {
  createId,
  parseProject,
  serialiseProject,
  type JobProgress,
  type JobResult,
  type JobTask,
  type MediaItem,
  type Project,
} from "@renderly/core";
import { crc32, PIECE, readZip, ZipWriter, type ZipEntry } from "./big-zip";
import { freeName, list, remove, subdir, writeText, type Dir } from "./fs";
import { resolveMedia } from "./media";
import {
  COVER_FILE,
  folderName,
  FOLDERS,
  listProjects,
  META_FILE,
  metaOf,
  metaText,
  PROJECT_FILE,
} from "./projects";

/** How a project file's name ends: a zip to every other program. */
export const ARCHIVE_EXTENSION = ".renderly.zip";
export const ARCHIVE_MANIFEST = "renderly-archive.json";
const ARCHIVE_VERSION = 1;
const MAX_MANIFEST = 32 * 1024 * 1024;
const MAX_PROJECT = 512 * 1024 * 1024;
/** In a folder that is still being imported; its lock says whether anyone still is. */
const IMPORTING = ".importing";
const lockName = (folder: string) => `renderly-import-${folder}`;

/** Something the project uses that could not be put in. */
export interface MissingFile {
  kind: "media" | "font" | "lut" | "picture" | "pack";
  name: string;
}

interface Manifest {
  format: "renderly-archive";
  version: number;
  project: { id: string; name: string };
  /** Says what each file's `digest` is, for whoever reads this without the app. */
  digest: string;
  files: { path: string; size: number; digest: string }[];
  missing: MissingFile[];
}
const DIGEST = "base64 SHA-256 of the SHA-256 of each 4 MiB of the file, one after another";

// --- names ---

const FOLDERS_IN = ["media", "fonts", "packs", "luts", "images"];
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;
// eslint-disable-next-line no-control-regex
const FORBIDDEN = /[\u0000-\u001f\u007f\\/:*?"<>|]/;

/** Whether one part of a path is a plain name on every system. */
const plainName = (name: string): boolean =>
  name.length > 0 &&
  name.length <= 200 &&
  !name.startsWith(".") &&
  !/[. ]$/.test(name) &&
  !RESERVED.test(name) &&
  !FORBIDDEN.test(name);

/** Whether `path` may be in an archive: a file the project folder has a place for, nothing else. */
export function archivePath(path: string): boolean {
  if (path === PROJECT_FILE || path === ARCHIVE_MANIFEST || path === COVER_FILE) return true;
  const parts = path.split("/");
  return (
    parts.length >= 2 &&
    parts.length <= 10 &&
    FOLDERS_IN.includes(parts[0] ?? "") &&
    parts.every(plainName)
  );
}

/** Names that differ only in case, or in how an accent is written, are one file on some systems. */
const sameFile = (path: string) => path.normalize("NFC").toLowerCase();

/** A media file's path in the archive: its name as any system takes it, free in `taken`. */
function mediaPath(name: string, taken: Set<string>): string {
  const cleaned =
    name
      .replace(new RegExp(FORBIDDEN, "g"), "_")
      .replace(/^\.+/, "_")
      .replace(/[. ]+$/, "") || "media";
  const dot = cleaned.lastIndexOf(".");
  const ext = dot > 0 ? cleaned.slice(dot, dot + 20) : "";
  let stem = (dot > 0 ? cleaned.slice(0, dot) : cleaned).slice(0, 150);
  if (RESERVED.test(stem)) stem = `_${stem}`;
  for (let n = 1; ; n++) {
    const path = `media/${stem}${n === 1 ? "" : ` (${n})`}${ext}`;
    if (taken.has(sameFile(path))) continue;
    taken.add(sameFile(path));
    return path;
  }
}

// --- digests ---

/** A file's digest, worked out as its pieces go by. */
class Digest {
  private readonly parts: ArrayBuffer[] = [];

  async add(piece: Uint8Array<ArrayBuffer>): Promise<void> {
    this.parts.push(await crypto.subtle.digest("SHA-256", piece));
  }

  async end(): Promise<string> {
    const all = await new Blob(this.parts).arrayBuffer();
    let binary = "";
    for (const byte of new Uint8Array(await crypto.subtle.digest("SHA-256", all)))
      binary += String.fromCharCode(byte);
    return btoa(binary);
  }
}

// --- jobs ---

class Cancelled extends Error {}

/** Runs `work` as a job: `check` throws once it is cancelled, and `work` cleans up after itself. */
function job<R>(work: (check: () => void) => Promise<R>): JobTask<R> {
  let cancelled = false;
  const check = () => {
    if (cancelled) throw new Cancelled();
  };
  const done = work(check).then(
    (value): JobResult<R> => ({ ok: true, value }),
    (error: unknown): JobResult<R> => {
      if (error instanceof Cancelled) return { ok: false, reason: "cancelled" };
      const full = error instanceof DOMException && error.name === "QuotaExceededError";
      const message = error instanceof Error ? error.message : String(error);
      return { ok: false, reason: "failed", message: full ? "There is not enough space" : message };
    },
  );
  return { done, cancel: () => (cancelled = true) };
}

// --- export ---

/** What an archive of the project would hold. */
export interface ArchivePlan {
  project: Project;
  files: { path: string; file: File }[];
  missing: MissingFile[];
  /** Missing media that only waits for the person's permission (`reconnectMedia`, then again). */
  reconnect: MediaItem[];
  /** Bytes of all the files. */
  size: number;
}

async function fileAt(dir: Dir, path: string): Promise<File | null> {
  const parts = path.split("/");
  const name = parts.pop() ?? "";
  try {
    let at = dir;
    for (const part of parts) at = await subdir(at, part, false);
    return await (await at.getFileHandle(name)).getFile();
  } catch {
    return null;
  }
}

async function filesUnder(dir: Dir, prefix: string): Promise<ArchivePlan["files"]> {
  const found: ArchivePlan["files"] = [];
  for (const entry of await list(dir)) {
    if (entry.name.startsWith(".")) continue;
    const path = `${prefix}${entry.name}`;
    if (entry.kind === "directory")
      found.push(...(await filesUnder(await subdir(dir, entry.name, false), `${path}/`)));
    else found.push({ path, file: await (await dir.getFileHandle(entry.name)).getFile() });
  }
  return found;
}

/**
 * Finds every file `project` (in `dir`) needs. Media that cannot be read now, and fonts, LUTs,
 * pictures and packs that are not in the folder, are listed as missing: the project is archived
 * without them, and importing it says so again.
 */
export async function planArchive(dir: Dir, project: Project): Promise<ArchivePlan> {
  const files: ArchivePlan["files"] = [];
  const missing: MissingFile[] = [];
  const taken = new Set<string>();
  const media: MediaItem[] = [];
  const reconnect: MediaItem[] = [];
  for (const item of project.media) {
    const state = await resolveMedia(dir, project.id, item);
    if (state.status !== "online") {
      missing.push({ kind: "media", name: item.name });
      if (state.reason === "permission") reconnect.push(item);
      // As a linked file, so that it can be found again where the project is opened.
      media.push({ ...item, link: "handle", path: item.name });
      continue;
    }
    const own = item.link === "copy" ? item.path.split("/").pop() : undefined;
    const path = mediaPath(own ?? item.name, taken);
    files.push({ path, file: state.file });
    media.push({ ...item, link: "copy", path });
  }
  const add = async (kind: MissingFile["kind"], name: string, path: string) => {
    if (taken.has(sameFile(path))) return;
    taken.add(sameFile(path));
    const file = await fileAt(dir, path);
    if (file) files.push({ path, file });
    else missing.push({ kind, name });
  };
  for (const font of project.fonts)
    for (const { file } of font.files) await add("font", font.family, file);
  for (const lut of project.luts) await add("lut", lut.name, lut.file);
  for (const { background } of project.sequences)
    if (background.image) await add("picture", background.image.name, background.image.file);
  for (const pack of project.packs) {
    const folder = `${pack.id}@${pack.version}`;
    const found = await subdir(dir, "packs", false)
      .then((packs) => subdir(packs, folder, false))
      .then((from) => filesUnder(from, `packs/${folder}/`))
      .catch(() => []);
    if (found.length === 0) missing.push({ kind: "pack", name: folder });
    files.push(...found);
  }
  await fileAt(dir, COVER_FILE).then((file) => file && files.push({ path: COVER_FILE, file }));
  const bad = files.find(({ path }) => !archivePath(path));
  if (bad) throw new Error(`"${bad.path}" has a name that other computers cannot use`);
  return {
    project: { ...project, media },
    files,
    missing,
    reconnect,
    size: files.reduce((sum, { file }) => sum + file.size, 0),
  };
}

/** Writes a plan into `target`. On a failure or a cancel the file is removed. */
export function writeArchive(
  plan: ArchivePlan,
  target: FileSystemFileHandle,
  report: (progress: JobProgress) => void,
  /** For tests: sizes from here up are written as ZIP64. */
  limit?: number,
): JobTask<{ bytes: number; missing: MissingFile[] }> {
  return job(async (check) => {
    const writable = await target.createWritable();
    try {
      const zip = new ZipWriter(writable, limit);
      const manifest: Manifest = {
        format: "renderly-archive",
        version: ARCHIVE_VERSION,
        project: { id: plan.project.id, name: plan.project.name },
        digest: DIGEST,
        files: [],
        missing: plan.missing,
      };
      let done = 0;
      const add = async (path: string, file: Blob, counts: boolean) => {
        check();
        const digest = new Digest();
        await zip.add(path, file, async (piece) => {
          check();
          await digest.add(piece);
          if (!counts) return;
          done += piece.length;
          report({ done, total: plan.size, detail: path });
        });
        manifest.files.push({ path, size: file.size, digest: await digest.end() });
      };
      await add(PROJECT_FILE, new Blob([serialiseProject(plan.project)]), false);
      for (const { path, file } of plan.files) await add(path, file, true);
      await zip.add(ARCHIVE_MANIFEST, new Blob([`${JSON.stringify(manifest, null, 2)}\n`]));
      await zip.finish();
      check();
      await writable.close();
      return { bytes: zip.bytes, missing: plan.missing };
    } catch (error) {
      await writable.abort().catch(() => undefined);
      const { remove: removeFile } = target as { remove?: () => Promise<void> };
      await removeFile?.call(target).catch(() => undefined);
      throw error;
    }
  });
}

// --- import ---

const refuse = (why: string): never => {
  throw new Error(why);
};

function readManifest(text: string): Manifest {
  let value: Partial<Manifest> | null = null;
  try {
    value = JSON.parse(text) as Partial<Manifest> | null;
  } catch {
    // refused below
  }
  if (typeof value !== "object" || value?.format !== "renderly-archive")
    return refuse("It is not a project file");
  if (typeof value.version !== "number" || value.version > ARCHIVE_VERSION)
    return refuse("It was made by a newer version of Renderly");
  const { files, missing } = value;
  const ok =
    Array.isArray(files) &&
    files.every(
      (f) =>
        typeof f?.path === "string" && Number.isSafeInteger(f.size) && typeof f.digest === "string",
    ) &&
    Array.isArray(missing) &&
    missing.every((m) => typeof m?.kind === "string" && typeof m.name === "string");
  return ok ? (value as Manifest) : refuse("Its list of files is damaged");
}

/** Checks what can be checked without reading contents: every name, and the list of files. */
async function inspect(
  file: Blob,
): Promise<{ manifest: Manifest; entries: Map<string, ZipEntry> }> {
  const entries = new Map<string, ZipEntry>();
  const seen = new Set<string>();
  for (const entry of await readZip(file)) {
    if (!archivePath(entry.name)) refuse(`It holds a file with an unsafe name: "${entry.name}"`);
    if (seen.has(sameFile(entry.name))) refuse(`It holds "${entry.name}" twice`);
    seen.add(sameFile(entry.name));
    entries.set(entry.name, entry);
  }
  const listed = entries.get(ARCHIVE_MANIFEST);
  if (!listed || listed.size > MAX_MANIFEST) return refuse("It is not a project file");
  const manifest = readManifest(await listed.data.text());
  entries.delete(ARCHIVE_MANIFEST);
  const named = new Set(manifest.files.map((f) => f.path));
  for (const { path, size } of manifest.files)
    if (entries.get(path)?.size !== size) refuse(`"${path}" is missing or has another size`);
  if (named.size !== entries.size || named.size !== manifest.files.length)
    refuse("What it holds is not what its list says");
  return { manifest, entries };
}

export interface ImportedArchive {
  folder: string;
  name: string;
  missing: MissingFile[];
}

export interface ArchiveImportOptions {
  /** Free space where it goes, when that can be known. */
  free?: () => Promise<number | null>;
  /** The name when the same project is there already (it stays; this one gets a new id). */
  copyName?: (name: string) => string;
  now?: number;
}

const gigabytes = (bytes: number) => `${(bytes / 1e9).toFixed(bytes < 1e8 ? 3 : 1)} GB`;

/** Unpacks an archive into a new project folder under `root`. */
export function importArchive(
  root: Dir,
  file: Blob,
  report: (progress: JobProgress) => void,
  options: ArchiveImportOptions = {},
): JobTask<ImportedArchive> {
  return job(async (check) => {
    const { manifest, entries } = await inspect(file);
    const total = manifest.files.reduce((sum, f) => sum + f.size, 0);
    const free = (await options.free?.()) ?? null;
    if (free !== null && total > free)
      refuse(`It needs ${gigabytes(total)} and only ${gigabytes(free)} are free here`);
    const digests = new Map(manifest.files.map((f) => [f.path, f.digest]));

    /** Reads a file in pieces; at the end its checksum and digest must be the ones it came with. */
    const through = async (path: string, each: (piece: Uint8Array<ArrayBuffer>) => unknown) => {
      const entry = entries.get(path) ?? refuse(`"${path}" is missing`);
      const digest = new Digest();
      let crc = 0;
      for (let at = 0; at < entry.size; at += PIECE) {
        check();
        const end = Math.min(entry.size, at + PIECE);
        const piece = new Uint8Array(await entry.data.slice(at, end).arrayBuffer());
        if (piece.length !== end - at) refuse("The file is cut short or damaged");
        crc = crc32(piece, crc);
        await digest.add(piece);
        await each(piece);
      }
      if (crc !== entry.crc || (await digest.end()) !== digests.get(path))
        refuse(`"${path}" is damaged: its content does not match its checksum`);
    };

    // The project first: if it cannot be read there is no point in gigabytes of media.
    if ((entries.get(PROJECT_FILE)?.size ?? Infinity) > MAX_PROJECT)
      refuse("It holds no project that can be read");
    const pieces: BlobPart[] = [];
    await through(PROJECT_FILE, (piece) => pieces.push(piece));
    const parsed = parseProject(await new Blob(pieces).text());
    if (!parsed.ok)
      return refuse(
        parsed.reason === "newer"
          ? "Its project was made by a newer version of Renderly"
          : "Its project is not valid",
      );
    let { project } = parsed;
    if ((await listProjects(root)).some(({ meta }) => meta.id === project.id)) {
      const name = options.copyName?.(project.name) ?? project.name;
      project = { ...project, id: createId(), name };
    }

    const folder = await freeName(root, folderName(project.name, project.id));
    return withLock(folder, async () => {
      const dir = await subdir(root, folder);
      try {
        await writeText(dir, IMPORTING, "");
        for (const name of FOLDERS) await subdir(dir, name);
        let done = 0;
        for (const { path } of manifest.files) {
          if (path === PROJECT_FILE) continue;
          const parts = path.split("/");
          const name = parts.pop() ?? "";
          let to = dir;
          for (const part of parts) to = await subdir(to, part);
          const handle = await to.getFileHandle(name, { create: true });
          const writable = await handle.createWritable();
          try {
            await through(path, async (piece) => {
              await writable.write(piece);
              done += piece.length;
              report({ done, total, detail: path });
            });
            await writable.close();
          } catch (error) {
            await writable.abort().catch(() => undefined);
            throw error;
          }
        }
        check();
        await writeText(dir, PROJECT_FILE, serialiseProject(project));
        // From here it is on the home screen.
        const meta = metaOf(
          project,
          options.now ?? Date.now(),
          entries.has(COVER_FILE) ? COVER_FILE : null,
        );
        await writeText(dir, META_FILE, metaText(meta));
        await remove(dir, IMPORTING);
        return { folder, name: project.name, missing: manifest.missing };
      } catch (error) {
        await remove(root, folder);
        throw error;
      }
    });
  });
}

const locks = () =>
  (globalThis as { navigator?: { locks?: LockManager } }).navigator?.locks ?? null;

/** Runs `work` while holding the import lock of `folder`, so nobody clears it away. */
async function withLock<R>(folder: string, work: () => Promise<R>): Promise<R> {
  const manager = locks();
  return manager ? ((await manager.request(lockName(folder), work)) as R) : work();
}

/**
 * Removes what an import left when its tab was closed or crashed half way: a folder still marked
 * as being imported that no tab is importing. For browser storage, which no one else can tidy.
 */
export async function clearBrokenImports(root: Dir): Promise<void> {
  const manager = locks();
  if (!manager) return;
  for (const { name, kind } of await list(root)) {
    if (kind !== "directory" || name.startsWith(".")) continue;
    const dir = await subdir(root, name, false);
    if (!(await fileAt(dir, IMPORTING))) continue;
    await manager.request(lockName(name), { ifAvailable: true }, async (lock) => {
      if (!lock) return;
      // Complete but for the last step: only the mark is left over.
      if (await fileAt(dir, META_FILE)) await remove(dir, IMPORTING);
      else await remove(root, name);
    });
  }
}
