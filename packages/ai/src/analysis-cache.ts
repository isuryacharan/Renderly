// The analysis cache: what a model found in a media file, kept in the project folder beside the
// waveform peaks (cache/, safe to delete: it is worked out again when missing), so asking again
// is instant. Not project data: no schema, no undo.
//
//   cache/analysis/speech/<media fingerprint>-<stream>/<model id>@<model hash>/<language>-<range>.json
//
// The fingerprint (size, modified time, the hash of the file's head; S1.6) names the file, so the
// same file gives the same words in any project or under any media id. The model's content hash
// names the exact weights, so another copy or version of the model never reuses old words.
// A transcript is written whole and atomically (`createWritable` swaps the file in on close), and
// only once a job has finished: a cancelled or failed job leaves nothing behind.

import type { Transcript } from "./transcript";

export type Dir = FileSystemDirectoryHandle;

export interface MediaFingerprint {
  size: number;
  modified: number;
  head: string;
}

export interface TranscriptKey {
  fingerprint: MediaFingerprint;
  stream: number;
  model: { id: string; hash: string };
  /** What was asked for: a language code, or "auto". */
  language: string;
  /** Media time in flicks; null for the whole file. */
  range: { start: number; end: number } | null;
}

const FORMAT = "renderly-transcript";
const VERSION = 1;

const safe = (s: string) => s.replace(/[^A-Za-z0-9._-]/g, "_");

/** The folder and file name a transcript is kept under. */
export function transcriptPath(key: TranscriptKey): { folders: string[]; file: string } {
  const { size, modified, head } = key.fingerprint;
  return {
    folders: [
      "cache",
      "analysis",
      "speech",
      `${size}-${modified}-${head.replace(/[^A-Za-z0-9]/g, "")}-${key.stream}`,
      safe(`${key.model.id}@${key.model.hash.replace(/^sha256-/, "").slice(0, 32)}`),
    ],
    file: `${safe(key.language)}-${key.range ? `${key.range.start}-${key.range.end}` : "all"}.json`,
  };
}

async function folder(project: Dir, names: string[], create: boolean): Promise<Dir | null> {
  let dir = project;
  try {
    for (const name of names) dir = await dir.getDirectoryHandle(name, { create });
    return dir;
  } catch {
    return null;
  }
}

async function readExact(project: Dir, key: TranscriptKey): Promise<Transcript | null> {
  const { folders, file } = transcriptPath(key);
  const dir = await folder(project, folders, false);
  if (!dir) return null;
  try {
    const parsed = JSON.parse(await (await (await dir.getFileHandle(file)).getFile()).text()) as {
      format?: string;
      version?: number;
      transcript?: Transcript;
    };
    if (parsed.format !== FORMAT || parsed.version !== VERSION || !parsed.transcript) return null;
    return parsed.transcript;
  } catch {
    return null;
  }
}

/**
 * The kept transcript for `key`, or null. A range is also answered from a transcript of the
 * whole file, by the words that start inside it.
 */
export async function readTranscript(project: Dir, key: TranscriptKey): Promise<Transcript | null> {
  const exact = await readExact(project, key);
  if (exact || !key.range) return exact;
  const whole = await readExact(project, { ...key, range: null });
  if (!whole) return null;
  const { start, end } = key.range;
  return { ...whole, words: whole.words.filter((w) => w.start >= start && w.start < end) };
}

/** Keeps a finished transcript. */
export async function writeTranscript(
  project: Dir,
  key: TranscriptKey,
  transcript: Transcript,
): Promise<void> {
  const { folders, file } = transcriptPath(key);
  const dir = (await folder(project, folders, true)) as Dir;
  const writable = await (await dir.getFileHandle(file, { create: true })).createWritable();
  try {
    await writable.write(JSON.stringify({ format: FORMAT, version: VERSION, key, transcript }));
    await writable.close();
  } catch (error) {
    await writable.abort().catch(() => undefined);
    throw error;
  }
}
