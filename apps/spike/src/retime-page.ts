// The retime lab (S9.5, decision 0052): reads footage backwards through the real decode worker and
// compares it with the same footage read forwards; makes reverse copies; and times the retimer.
// `pnpm bench --only retime` drives it.

import "@renderly/ui/fonts.css";
import "@renderly/ui/styles.css";
import "./spike.css";
import { betweenCost, betweenTest, smearTest, type BetweenScene } from "@renderly/engine";
import {
  createDecodeClient,
  FLICKS_PER_SECOND,
  REVERSE_BOX,
  transcodeProxy,
  type DecodedFrame,
} from "@renderly/media";

const inputOf = (file: string | Blob) => (typeof file === "string" ? { url: file } : file);

/** A picture's fingerprint (FNV-1a over its luma and chroma bytes). */
async function digest(frame: VideoFrame): Promise<string> {
  const bytes = new Uint8Array(frame.allocationSize());
  await frame.copyTo(bytes);
  let h = 0x811c9dc5;
  const words = new Uint32Array(bytes.buffer, 0, bytes.length >> 2);
  for (const word of words) h = Math.imul(h ^ word, 0x01000193) ^ (h >>> 15);
  return `${frame.format}:${(h >>> 0).toString(16)}`;
}

interface Read {
  time: number;
  start?: number;
  duration: number;
  hash: string;
}

/** Plays a range and keeps each frame's time and fingerprint, letting each go as it is read. */
async function readAll(
  url: string | Blob,
  from: number,
  to: number,
  read?: { reverse?: number; extra?: boolean; holdBytes?: number },
  hash = true,
) {
  const client = createDecodeClient();
  try {
    const info = await client.open(inputOf(url));
    if (!info.ok) throw new Error(info.reason);
    const frames: Read[] = [];
    let chain: Promise<unknown> = Promise.resolve();
    const started = performance.now();
    let first = 0;
    const keep = async (f: DecodedFrame) => {
      frames.push({
        time: f.time,
        ...(f.start === undefined ? {} : { start: f.start }),
        duration: f.duration,
        hash: hash ? await digest(f.frame) : "",
      });
      f.release();
    };
    const play = client.play(
      from,
      to,
      (f) => {
        if (!first) first = performance.now() - started;
        chain = chain.then(() => keep(f));
      },
      0,
      read,
    );
    await play.done;
    await chain;
    const ms = performance.now() - started;
    const { framesHeld, framesInFlight } = await client.stats();
    return {
      frames,
      ms,
      first,
      held: framesHeld,
      inFlight: framesInFlight,
      duration: info.duration,
    };
  } finally {
    client.terminate();
  }
}

/** Reads [from, to) of a file both ways and reports every difference. */
async function checkReverse(options: {
  url: string | Blob;
  from: number;
  to: number;
  holdMB?: number;
  seeks?: number;
}) {
  const sec = (s: number) => Math.round(s * FLICKS_PER_SECOND);
  const a = sec(options.from);
  const forward = await readAll(options.url, a, sec(options.to));
  const D = forward.duration;
  const b = Math.min(D, sec(options.to));
  const holdBytes = (options.holdMB ?? 256) * 1024 * 1024;
  const back = await readAll(options.url, D - b, D - a, { reverse: D, holdBytes });
  const expected = [...forward.frames].reverse();
  let wrong = 0;
  let gaps = 0;
  back.frames.forEach((f, i) => {
    const e = expected[i];
    if (!e || f.hash !== e.hash || f.start !== D - e.time - e.duration) wrong++;
    const next = back.frames[i + 1];
    if (next && Math.abs(f.time + f.duration - next.time) > FLICKS_PER_SECOND / 900) gaps++;
  });
  // Exact seeks land on the same pictures.
  const client = createDecodeClient();
  let seekWrong = 0;
  try {
    await client.open(inputOf(options.url));
    const n = options.seeks ?? 8;
    for (let k = 0; k < n; k++) {
      const i = Math.floor(((k + 0.5) / n) * back.frames.length);
      const f = back.frames[i] as Read;
      const got = await client.seek(f.start as number, "exact", { reverse: D });
      if (!got || (await digest(got.frame)) !== f.hash || got.start !== f.start) seekWrong++;
      got?.release();
    }
  } finally {
    client.terminate();
  }
  return {
    frames: forward.frames.length,
    back: back.frames.length,
    wrong,
    gaps,
    seekWrong,
    held: back.held,
    inFlight: back.inFlight,
    forwardFps: (forward.frames.length * 1000) / forward.ms,
    backFps: (back.frames.length * 1000) / back.ms,
    firstMs: back.first,
    format: forward.frames[0]?.hash.split(":")[0],
  };
}

/** How fast a file reads backwards, without looking at the pictures. */
async function reverseSpeed(options: {
  url: string | Blob;
  from: number;
  to: number;
  holdMB?: number;
}) {
  const sec = (s: number) => Math.round(s * FLICKS_PER_SECOND);
  const client = createDecodeClient();
  const info = await client.open(inputOf(options.url));
  client.terminate();
  if (!info.ok) throw new Error(info.reason);
  const D = info.duration;
  const r = await readAll(
    options.url,
    D - sec(options.to),
    D - sec(options.from),
    { reverse: D, holdBytes: (options.holdMB ?? 256) * 1024 * 1024 },
    false,
  );
  return { frames: r.frames.length, fps: (r.frames.length * 1000) / r.ms, firstMs: r.first };
}

/** Pictures between two frames of a drawn scene, against the true ones (retime-scenes.ts). */
const between = (scene: BetweenScene, width = 960, height = 540) =>
  betweenTest(new OffscreenCanvas(16, 16), scene, width, height);

/** GPU time of a retimed frame at a size. */
const flowCost = (width: number, height: number) =>
  betweenCost(new OffscreenCanvas(16, 16), width, height);

/** The footage blur against the scene truly averaged over the shutter. */
const smear = (scene: BetweenScene, shutter = 180, width = 960, height = 540) =>
  smearTest(new OffscreenCanvas(16, 16), scene, shutter, width, height);

/** A reverse copy of source seconds [from, to), as the editor makes one, and how long it took. */
async function reverseCopy(options: { url: string; from: number; to: number }) {
  const root = await navigator.storage.getDirectory();
  const handle = await root.getFileHandle("reverse-copy.mp4", { create: true });
  const started = performance.now();
  const result = await transcodeProxy({ url: options.url }, await handle.createWritable(), {
    box: REVERSE_BOX,
    range: { from: options.from * FLICKS_PER_SECOND, to: options.to * FLICKS_PER_SECOND },
  });
  return { ...result, ms: performance.now() - started, file: await handle.getFile() };
}

const lab = { reverseCopy, checkReverse, reverseSpeed, between, smear, flowCost };
export type RetimeLab = typeof lab;
(globalThis as unknown as { retimeLab: RetimeLab }).retimeLab = lab;
Object.assign(window, { pageReadyAt: performance.now() });
