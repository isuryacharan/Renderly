// Loudness against ffmpeg's EBU R128 filter (S8.1): the same samples measured by our meter and
// by `ffmpeg -af ebur128=peak=true`. Runs only where ffmpeg is found: `RENDERLY_FFMPEG` names it,
// else `ffmpeg` on the PATH. Real recordings come from `RENDERLY_TEST_MEDIA` (a folder holding
// `speech/*.wav` and `h_audio_2h.m4a`, as the main checkout's test-media) when it is set.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { LoudnessMeter } from "../packages/audio/src/loudness";

const RATE = 48000;

function findFfmpeg() {
  const named = process.env["RENDERLY_FFMPEG"];
  if (named) return existsSync(named) ? named : null;
  const probe = spawnSync("ffmpeg", ["-version"], { encoding: "utf8" });
  return probe.status === 0 ? "ffmpeg" : null;
}
const ffmpeg = findFfmpeg();
const media = process.env["RENDERLY_TEST_MEDIA"];
/** ffmpeg's summary of a file (or the first `seconds` of it). */
function ffmpegLoudness(file, seconds) {
  const args = ["-hide_banner", "-nostats", "-i", file];
  if (seconds) args.push("-t", String(seconds));
  // The same stereo samples ours reads (a mono file is spread the same way).
  args.push(
    "-af",
    "aresample=48000,aformat=channel_layouts=stereo,ebur128=peak=true",
    "-f",
    "null",
    "-",
  );
  const out = spawnSync(ffmpeg, args, { encoding: "utf8", maxBuffer: 1 << 28 });
  const summary = out.stderr.slice(out.stderr.lastIndexOf("Summary:"));
  const read = (label) => {
    const match = new RegExp(`${label}:\\s+(-?[\\d.]+|-inf)`).exec(summary);
    if (!match) throw new Error(`no ${label} in ffmpeg's summary:\n${summary}`);
    return match[1] === "-inf" ? -Infinity : Number(match[1]);
  };
  return { integrated: read("I"), range: read("LRA"), truePeak: read("Peak") };
}
/** The file decoded by ffmpeg to 48 kHz stereo floats, measured by our meter. */
function ourLoudness(file, seconds) {
  const args = ["-hide_banner", "-nostats", "-i", file];
  if (seconds) args.push("-t", String(seconds));
  args.push("-ac", "2", "-ar", String(RATE), "-f", "f32le", "-");
  const raw = execFileSync(ffmpeg, args, { maxBuffer: 2 ** 30, stdio: "pipe" });
  const samples = new Float32Array(
    raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength),
  );
  const meter = new LoudnessMeter(RATE, 2);
  const chunk = 4096;
  const left = new Float32Array(chunk);
  const right = new Float32Array(chunk);
  for (let at = 0; at < samples.length / 2; at += chunk) {
    const n = Math.min(chunk, samples.length / 2 - at);
    for (let i = 0; i < n; i++) {
      left[i] = samples[(at + i) * 2];
      right[i] = samples[(at + i) * 2 + 1];
    }
    meter.push([left, right], n);
  }
  return meter.result();
}
/** A 32-bit float stereo WAV. */
function writeWav(file, left, right) {
  const frames = left.length;
  const data = frames * 8;
  const buffer = Buffer.alloc(44 + data);
  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(36 + data, 4);
  buffer.write("WAVEfmt ", 8);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(3, 20); // IEEE float
  buffer.writeUInt16LE(2, 22);
  buffer.writeUInt32LE(RATE, 24);
  buffer.writeUInt32LE(RATE * 8, 28);
  buffer.writeUInt16LE(8, 32);
  buffer.writeUInt16LE(32, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(data, 40);
  for (let i = 0; i < frames; i++) {
    buffer.writeFloatLE(left[i], 44 + i * 8);
    buffer.writeFloatLE(right[i], 48 + i * 8);
  }
  writeFileSync(file, buffer);
}
/** Seeded noise, so the files are the same on every run. */
function noise(seed) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 2 ** 31 - 1;
  };
}
function signals() {
  const make = (seconds, fn) => {
    const n = Math.round(seconds * RATE);
    const left = new Float32Array(n);
    const right = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const [l, r] = fn(i / RATE, i);
      left[i] = l;
      right[i] = r;
    }
    return { left, right };
  };
  const amp = (db) => 10 ** (db / 20);
  const rand = noise(7);
  const rand2 = noise(11);
  return [
    {
      name: "1 kHz at -20 dBFS",
      ...make(20, (t) => [
        amp(-20) * Math.sin(2 * Math.PI * 1000 * t),
        amp(-20) * Math.sin(2 * Math.PI * 1000 * t),
      ]),
    },
    {
      name: "steps -36, -16, -26 dBFS",
      ...make(30, (t) => {
        const level = t < 10 ? -36 : t < 20 ? -16 : -26;
        const v = amp(level) * Math.sin(2 * Math.PI * 1000 * t);
        return [v, v];
      }),
    },
    {
      name: "100 Hz left, 5 kHz right",
      ...make(15, (t) => [
        amp(-12) * Math.sin(2 * Math.PI * 100 * t),
        amp(-18) * Math.sin(2 * Math.PI * 5000 * t),
      ]),
    },
    {
      name: "noise swelling over 40 s",
      // Known to differ from ffmpeg (the numbers are still printed). Loudness range: ffmpeg
      // also counts the 3 s windows before the first one fills (padded with silence), which
      // matters when a signal starts quieter than it goes on; Tech 3342 and our meter count
      // full windows only (counting the partial ones, ours gives 22.89 LU here too). True peak:
      // full-band white noise has energy up to 24 kHz, where the two 4x interpolators differ.
      differs: ["range", "truePeak"],
      ...make(40, (t) => {
        const g = amp(-40 + 30 * (0.5 - 0.5 * Math.cos((2 * Math.PI * t) / 20)));
        return [g * rand(), g * rand()];
      }),
    },
    {
      name: "tone, noise and a 11.5 kHz peak",
      ...make(25, (t, i) => {
        const bed = amp(-24) * rand2();
        const tone = amp(-14) * Math.sin(2 * Math.PI * 220 * t) * (t % 4 < 2 ? 1 : 0.2);
        const peak = i % RATE < 480 ? amp(-2) * Math.sin(2 * Math.PI * 11500 * t + 0.7) : 0;
        return [bed + tone + peak, bed - tone];
      }),
    },
  ];
}
const results = [];
describe.skipIf(!ffmpeg)("loudness against ffmpeg ebur128", () => {
  const folder = mkdtempSync(join(tmpdir(), "renderly-loudness-"));
  afterAll(() => {
    rmSync(folder, { recursive: true, force: true });
    console.log(`loudness against ffmpeg (ours / ffmpeg):\n${results.join("\n")}`);
  });
  const compare = (name, ours, theirs, differs = []) => {
    results.push(
      `  ${name}: I ${ours.integrated.toFixed(2)} / ${theirs.integrated.toFixed(1)} LUFS, ` +
        `LRA ${ours.range.toFixed(2)} / ${theirs.range.toFixed(1)} LU, ` +
        `TP ${ours.truePeak.toFixed(2)} / ${theirs.truePeak.toFixed(1)} dBTP`,
    );
    // ffmpeg prints one decimal, so ±0.05 of rounding sits inside the 0.1 LU.
    expect(Math.abs(ours.integrated - theirs.integrated)).toBeLessThanOrEqual(0.15);
    if (!differs.includes("range"))
      expect(Math.abs(ours.range - theirs.range)).toBeLessThanOrEqual(0.15);
    // Both oversample 4×, with different interpolation filters.
    if (!differs.includes("truePeak"))
      expect(Math.abs(ours.truePeak - theirs.truePeak)).toBeLessThanOrEqual(0.3);
  };
  for (const signal of signals())
    it(signal.name, () => {
      const file = join(folder, `${signal.name.replace(/[^a-z0-9]+/gi, "-")}.wav`);
      writeWav(file, signal.left, signal.right);
      compare(signal.name, ourLoudness(file), ffmpegLoudness(file), signal.differs);
    });
  const recordings = media
    ? [
        ["speech/en-talk.wav", 600],
        ["speech/ar-fleurs.wav", undefined],
        ["speech/hi-fleurs.wav", undefined],
        ["h_audio_2h.m4a", 300],
        ["out/bench-mix.m4a", 300],
      ]
        .map(([path, seconds]) => ({ path: join(media, path), seconds }))
        .filter(({ path }) => existsSync(path))
    : [];
  for (const { path, seconds } of recordings)
    it(`recording ${relative(media ?? "", path)}`, { timeout: 120_000 }, () => {
      const s = seconds;
      compare(relative(media ?? "", path), ourLoudness(path, s), ffmpegLoudness(path, s));
    });
});
