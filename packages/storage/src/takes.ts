// Voice-over takes while they are being recorded (S8.4, decision 0050). A browser only keeps what
// was written to a file when the file is closed, so a take is written as short closed parts and
// joined into one WAV file at the end: a tab that crashes loses at most the last part.
//
//   media/.takes/<id>/take.json      where the take belongs, for putting it back after a crash
//   media/.takes/<id>/000000.pcm …   the parts: 24-bit little-endian mono, without headers
//   media/Voice-over 1.wav           the finished take
//
// Nothing here holds more than one part of a take in memory.

import { list, readText, remove, subdir, writeText, type Dir } from "./fs";
import { freeFileName } from "./media";

/** Sound in one part, s: what a crash can lose. */
export const PART_SECONDS = 2;
const BYTES = 3;
const FOLDER = ".takes";
const INFO = "take.json";

export interface TakeInfo {
  version: 1;
  id: string;
  /** The finished file's name, without its ending. */
  name: string;
  rate: number;
  /** The sequence it was recorded on, and where the playhead was when recording began (flicks). */
  sequence: string;
  at: number;
  /**
   * The sample of the take that belongs at `at` (what was recorded before it is the lead-in and
   * the devices' delays); null until it was measured.
   */
  offset: number | null;
  /** The finished file in the project folder, once the parts were joined. */
  file?: string;
}

const partName = (n: number) => `${String(n).padStart(6, "0")}.pcm`;

async function takesDir(project: Dir, create: boolean): Promise<Dir> {
  return subdir(await subdir(project, "media", create), FOLDER, create);
}

async function takeDir(project: Dir, id: string, create = false): Promise<Dir> {
  return subdir(await takesDir(project, create), id, create);
}

/** Samples from -1 to 1 as 24-bit little-endian PCM. */
export function toPcm24(samples: Float32Array, count = samples.length): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(count * BYTES);
  for (let i = 0; i < count; i++) {
    const x = Math.max(-1, Math.min(1, samples[i] as number));
    const v = Math.min(8_388_607, Math.round(x * 8_388_608));
    out[i * BYTES] = v & 0xff;
    out[i * BYTES + 1] = (v >> 8) & 0xff;
    out[i * BYTES + 2] = (v >> 16) & 0xff;
  }
  return out;
}

/** The 44-byte header of a 24-bit mono WAV file holding `frames` samples. */
export function wavHeader(frames: number, rate: number): Uint8Array<ArrayBuffer> {
  const header = new DataView(new ArrayBuffer(44));
  const text = (at: number, s: string) =>
    [...s].forEach((c, i) => header.setUint8(at + i, c.charCodeAt(0)));
  const data = frames * BYTES;
  text(0, "RIFF");
  header.setUint32(4, 36 + data + (data % 2), true);
  text(8, "WAVEfmt ");
  header.setUint32(16, 16, true);
  header.setUint16(20, 1, true); // PCM
  header.setUint16(22, 1, true); // one channel
  header.setUint32(24, rate, true);
  header.setUint32(28, rate * BYTES, true);
  header.setUint16(32, BYTES, true);
  header.setUint16(34, 24, true);
  text(36, "data");
  header.setUint32(40, data, true);
  return new Uint8Array(header.buffer);
}

/** Writes one take's parts as its samples arrive. */
export class TakeWriter {
  private readonly part: Float32Array;
  private filled = 0;
  private parts = 0;

  private constructor(
    private readonly dir: Dir,
    private info: TakeInfo,
  ) {
    this.part = new Float32Array(Math.round(info.rate * PART_SECONDS));
  }

  static async create(project: Dir, info: TakeInfo): Promise<TakeWriter> {
    const writer = new TakeWriter(await takeDir(project, info.id, true), info);
    await writeText(writer.dir, INFO, JSON.stringify(info));
    return writer;
  }

  /** Adds samples; resolves once every part they completed is on disk. */
  async append(samples: Float32Array, count = samples.length): Promise<void> {
    for (let done = 0; done < count;) {
      const n = Math.min(count - done, this.part.length - this.filled);
      this.part.set(samples.subarray(done, done + n), this.filled);
      this.filled += n;
      done += n;
      if (this.filled === this.part.length) await this.flush();
    }
  }

  /** Notes which sample belongs at the playhead, once known. */
  async setOffset(offset: number): Promise<void> {
    this.info = { ...this.info, offset };
    await writeText(this.dir, INFO, JSON.stringify(this.info));
  }

  /** Writes what is left as a last, shorter part. */
  async flush(): Promise<void> {
    if (this.filled === 0) return;
    const bytes = toPcm24(this.part, this.filled);
    await writeText(this.dir, partName(this.parts), new Blob([bytes]));
    this.parts++;
    this.filled = 0;
  }
}

export interface FinishedTake {
  info: TakeInfo;
  /** Its path in the project folder. */
  path: string;
  file: File;
  frames: number;
}

async function readInfo(dir: Dir): Promise<TakeInfo | null> {
  try {
    const info = JSON.parse((await readText(dir, INFO)) ?? "null") as TakeInfo | null;
    return info?.version === 1 && info.rate > 0 && typeof info.name === "string" ? info : null;
  } catch {
    return null;
  }
}

/**
 * Joins a take's parts into one WAV file in media/ and returns it; null when nothing was recorded.
 * The parts stay until `discardTake`, so a crash before the take is on the timeline loses nothing;
 * a take already joined gives the file it has.
 */
export async function finishTake(project: Dir, id: string): Promise<FinishedTake | null> {
  const dir = await takeDir(project, id);
  const info = await readInfo(dir);
  if (!info) return null;
  const media = await subdir(project, "media");
  if (info.file) {
    const kept = await media
      .getFileHandle(info.file.replace(/^media\//, ""))
      .then((h) => h.getFile())
      .catch(() => null);
    if (kept && kept.size > 44)
      return { info, path: info.file, file: kept, frames: Math.floor((kept.size - 44) / BYTES) };
  }
  // Parts in order; a gap ends the take (a later part would be at the wrong time).
  const names = (await list(dir)).map((e) => e.name).filter((n) => n.endsWith(".pcm"));
  const parts: File[] = [];
  for (let n = 0; names.includes(partName(n)); n++) {
    const part = await (await dir.getFileHandle(partName(n))).getFile();
    if (part.size === 0) break;
    parts.push(part);
  }
  const frames = parts.reduce((sum, p) => sum + Math.floor(p.size / BYTES), 0);
  if (frames === 0) return null;
  const name = await freeFileName(media, `${info.name}.wav`);
  const handle = await media.getFileHandle(name, { create: true });
  const writable = await handle.createWritable();
  try {
    await writable.write(wavHeader(frames, info.rate));
    for (const part of parts) await writable.write(part);
    if ((frames * BYTES) % 2 === 1) await writable.write(new Uint8Array(1));
    await writable.close();
  } catch (error) {
    await writable.abort().catch(() => undefined);
    await remove(media, name);
    throw error;
  }
  const path = `media/${name}`;
  await writeText(dir, INFO, JSON.stringify({ ...info, file: path } satisfies TakeInfo));
  return { info, path, file: await handle.getFile(), frames };
}

/** Forgets a take's parts (it is on the timeline and saved, or was empty). */
export async function discardTake(project: Dir, id: string): Promise<void> {
  try {
    await remove(await takesDir(project, false), id);
  } catch {
    // no takes folder: nothing to forget
  }
}

/** Takes whose parts are still there: being recorded now, or cut short by a crash. */
export async function unfinishedTakes(project: Dir): Promise<string[]> {
  try {
    return (await list(await takesDir(project, false)))
      .filter((e) => e.kind === "directory")
      .map((e) => e.name);
  } catch {
    return [];
  }
}

/** Runs `work` while this tab holds the take: no other tab may finish a take being recorded. */
export function withTakeLock<T>(id: string, work: () => Promise<T>): Promise<T> {
  return navigator.locks.request(`renderly-take-${id}`, work) as Promise<T>;
}
