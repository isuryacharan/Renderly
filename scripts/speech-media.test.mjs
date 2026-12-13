// Speech detection on real recordings (S8.3): the two English recordings of `RENDERLY_TEST_MEDIA`
// (`speech/en-short.wav` and `speech/en-talk.wav`, as in the main checkout's test-media). Runs
// only where that folder is given. What is speech in them is told by their level alone, which is
// only right because they are clean: within 33 dB of the loud parts, gaps under 0.2 s closed.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SpeechDetector } from "../packages/audio/src/speech";
import { random } from "../packages/audio/src/speech-signals";

const media = process.env["RENDERLY_TEST_MEDIA"];
const file = (name) => join(media ?? "", "speech", `${name}.wav`);
const SECONDS = 120;

/** The first two minutes of a 16-bit WAV, its first channel. */
function readWav(path) {
  const bytes = readFileSync(path);
  let rate = 0;
  let channels = 1;
  for (let at = 12; at + 8 <= bytes.length;) {
    const name = bytes.toString("latin1", at, at + 4);
    const size = bytes.readUInt32LE(at + 4);
    if (name === "fmt ") {
      channels = bytes.readUInt16LE(at + 10);
      rate = bytes.readUInt32LE(at + 12);
      if (bytes.readUInt16LE(at + 22) !== 16) throw new Error("not a 16-bit WAV");
    } else if (name === "data") {
      const frames = Math.min(Math.floor(size / 2 / channels), rate * SECONDS);
      const samples = new Float32Array(frames);
      for (let i = 0; i < frames; i++)
        samples[i] = bytes.readInt16LE(at + 8 + i * 2 * channels) / 32768;
      return { samples, rate };
    }
    at += 8 + size + (size % 2);
  }
  throw new Error("no sound in the WAV");
}

function phrasesByLevel({ samples, rate }) {
  const hop = Math.round(rate / 100);
  const levels = [];
  for (let i = 0; i + hop <= samples.length; i += hop) {
    let sum = 0;
    for (let j = 0; j < hop; j++) sum += samples[i + j] ** 2;
    levels.push(10 * Math.log10(sum / hop + 1e-14));
  }
  const loud = levels.filter((l) => l > -90).sort((a, b) => a - b);
  const least = loud[Math.floor(loud.length * 0.95)] - 33;
  const spans = [];
  levels.forEach((level, i) => {
    if (level < least) return;
    const last = spans.at(-1);
    if (last && i - last.to < 20) last.to = i + 1;
    else spans.push({ from: i, to: i + 1 });
  });
  return spans
    .filter((s) => s.to - s.from >= 8)
    .map((s) => ({ from: s.from / 100, to: s.to / 100 }));
}

/** Pauses under 0.3 s closed: both sides may tell one of those and the other not. */
function joined(spans) {
  const out = [];
  for (const span of spans) {
    const last = out.at(-1);
    if (last && span.from - last.to < 0.3) last.to = span.to;
    else out.push({ ...span });
  }
  return out;
}

function detect(samples, rate) {
  const detector = new SpeechDetector(rate);
  for (let i = 0; i < samples.length; i += 1024) {
    const part = samples.subarray(i, i + 1024);
    detector.push(part, part.length);
  }
  return joined(detector.finish());
}

/** White noise `snr` dB under the sounding parts. */
function withNoise(samples, snr) {
  const next = random(5);
  let power = 0;
  let n = 0;
  for (const v of samples)
    if (Math.abs(v) > 0.003) {
      power += v * v;
      n++;
    }
  const level = Math.sqrt((power / n / 10 ** (snr / 10)) * 12); // uniform noise: variance 1/12
  return samples.map((v) => v + (next() - 0.5) * level);
}

describe.skipIf(!media || !existsSync(file("en-short")) || !existsSync(file("en-talk")))(
  "speech detection on real recordings",
  () => {
    for (const name of ["en-short", "en-talk"])
      for (const snr of [Infinity, 20])
        it(`${name}, ${snr === Infinity ? "as recorded" : `white noise at ${snr} dB`}: every phrase, none extra`, () => {
          const { samples, rate } = readWav(file(name));
          const phrases = joined(phrasesByLevel({ samples, rate }));
          const found = detect(snr === Infinity ? samples : withNoise(samples, snr), rate);
          expect(phrases.length).toBeGreaterThan(10);
          const over = (a) => (b) => b.from < a.to && b.to > a.from;
          expect(phrases.filter((p) => !found.some(over(p)))).toEqual([]);
          expect(found.filter((f) => !phrases.some(over(f)))).toEqual([]);
          const starts = [];
          const ends = [];
          for (const p of phrases) {
            const hits = found.filter(over(p));
            starts.push(Math.abs(hits[0].from - p.from));
            ends.push(Math.abs(hits.at(-1).to - p.to));
          }
          const at = (list, share) =>
            list.sort((a, b) => a - b)[Math.floor((list.length - 1) * share)];
          console.log(
            `${name} ${snr}: ${phrases.length} phrases; start median ${at(starts, 0.5).toFixed(3)} worst ${at(starts, 1).toFixed(3)} s; end median ${at(ends, 0.5).toFixed(3)} worst ${at(ends, 1).toFixed(3)} s`,
          );
          // A frame at 30 fps; a word's last breath may be under the noise.
          expect(at(starts, 1)).toBeLessThan(0.034);
          expect(at(ends, 0.9)).toBeLessThan(0.034);
          expect(at(ends, 1)).toBeLessThan(snr === Infinity ? 0.034 : 0.3);
        });
  },
);
