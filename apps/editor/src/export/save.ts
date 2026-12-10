// Where an export is written (R.3, decision record 0026). Browsers with a save picker ask the
// person; elsewhere the export is written into browser storage (OPFS `downloads/`), the same
// streaming path as a file on disk, and handed to the browser as a download once it is complete.
// The file is read by the browser from storage as it downloads, never into JS memory. Files kept
// there for a download are cleared the next time a page starts a download export.

interface SavePicker {
  showSaveFilePicker?(options: object): Promise<FileSystemFileHandle>;
}

const DOWNLOADS = "downloads";
/** Handles made here: their file goes to the downloads folder once written. */
const forDownload = new WeakSet<FileSystemFileHandle>();
let cleared = false;

/** Whether this browser can ask where to save (else exports are downloaded). */
export const canChooseWhereToSave = (): boolean =>
  typeof (globalThis as SavePicker).showSaveFilePicker === "function";

/** Whether `file` is to be downloaded once written. */
export const isDownload = (file: FileSystemFileHandle): boolean => forDownload.has(file);

/** A file name safe in any system's downloads folder. */
export function safeName(name: string): string {
  const cleaned = [...name]
    .map((c) => ('\\/:*?"<>|'.includes(c) || c.charCodeAt(0) < 32 ? "_" : c))
    .join("")
    .trim();
  return cleaned.length > 0 ? cleaned : "export";
}

/** `name`, or `name (2)`, `name (3)`… when `taken` has it. */
export function freeName(name: string, taken: ReadonlySet<string>): string {
  if (!taken.has(name)) return name;
  const dot = name.lastIndexOf(".");
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  for (let i = 2; ; i++) {
    const next = `${stem} (${i})${ext}`;
    if (!taken.has(next)) return next;
  }
}

async function downloadsFolder(): Promise<FileSystemDirectoryHandle> {
  const root = await navigator.storage.getDirectory();
  const dir = await root.getDirectoryHandle(DOWNLOADS, { create: true });
  if (!cleared) {
    // Files of an earlier page's downloads: the browser has its copy by now.
    cleared = true;
    const names: string[] = [];
    for await (const name of (dir as unknown as { keys(): AsyncIterable<string> }).keys())
      names.push(name);
    for (const name of names) await dir.removeEntry(name).catch(() => undefined);
  }
  return dir;
}

/** A file in browser storage that is downloaded as `name` once written. */
export async function downloadTarget(name: string): Promise<FileSystemFileHandle> {
  const dir = await downloadsFolder();
  const taken = new Set<string>();
  for await (const entry of (dir as unknown as { keys(): AsyncIterable<string> }).keys())
    taken.add(entry);
  const file = await dir.getFileHandle(freeName(safeName(name), taken), { create: true });
  forDownload.add(file);
  return file;
}

/** The save picker's file, or a download target when the browser has no save picker. */
export async function saveTarget(options: {
  suggestedName: string;
  [key: string]: unknown;
}): Promise<FileSystemFileHandle> {
  const picker = (globalThis as SavePicker).showSaveFilePicker;
  if (picker) return picker.call(globalThis, options);
  return downloadTarget(options.suggestedName);
}

declare global {
  interface Window {
    /** Dev builds only: the downloads handed to the browser, for the end-to-end checks. */
    renderlyDownloads?: string[];
  }
}

/** Hands a written download target to the browser as a download. */
export async function deliver(file: FileSystemFileHandle): Promise<void> {
  const blob = await file.getFile();
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = file.name;
  link.rel = "noopener";
  document.body.append(link);
  link.click();
  link.remove();
  if (import.meta.env.DEV) (window.renderlyDownloads ??= []).push(file.name);
  // The browser has started reading the file; the address is not needed after that.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
