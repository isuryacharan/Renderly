// Speech with a known transcript for the auto-caption checks (S4.7), into test-media/speech/
// (git-ignored; nothing here is committed):
//
// - en-talk.wav: a ten-minute talk spoken by Windows' built-in speech synthesis (System.Speech,
//   Windows only) from the opening of a public-domain book (Project Gutenberg), at 44.1 kHz so it
//   goes through the resampler; en-short.wav: its first minute or so.
// - hi-fleurs.wav, ar-fleurs.wav: the first recordings of the Hindi and Egyptian Arabic dev sets
//   of Google's FLEURS (CC-BY-4.0), joined with half a second of silence between them. Only the
//   start of each archive is downloaded.
//
// Each .wav has a .txt beside it with the words spoken.
//
//   node scripts/make-speech-media.mjs

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createGunzip } from "node:zlib";

const root = join(import.meta.dirname, "..");
const out = join(root, "test-media", "speech");
mkdirSync(out, { recursive: true });

// --- English: synthesised from a public-domain text ---

const BOOK = "https://www.gutenberg.org/cache/epub/1661/pg1661.txt"; // The Adventures of Sherlock Holmes

async function english() {
  if (existsSync(join(out, "en-talk.wav")) && existsSync(join(out, "en-short.wav"))) return;
  const text = await (await fetch(BOOK)).text();
  const body = text.slice(text.indexOf("To Sherlock Holmes she is always"));
  const words = body.replace(/\r/g, "").replace(/_/g, "").split(/\s+/).filter(Boolean);
  for (const [name, count] of [
    ["en-talk", 1800],
    ["en-short", 170],
  ]) {
    const spoken = words.slice(0, count).join(" ");
    writeFileSync(join(out, `${name}.txt`), `${spoken}\n`);
    const script = `
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$s.SelectVoice("Microsoft Zira Desktop")
$f = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(44100, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
$s.SetOutputToWaveFile("${join(out, `${name}.wav`)}", $f)
$s.Speak([System.IO.File]::ReadAllText("${join(out, `${name}.txt`)}"))
$s.Dispose()`;
    execFileSync("powershell", ["-NoProfile", "-Command", script], { stdio: "inherit" });
    console.log(`${name}.wav: ${count} words, ${seconds(join(out, `${name}.wav`)).toFixed(1)} s`);
  }
}

function seconds(wav) {
  const bytes = readFileSync(wav);
  const rate = bytes.readUInt32LE(24);
  const block = bytes.readUInt16LE(32);
  return (bytes.length - 44) / rate / block;
}

// --- Hindi and Arabic: FLEURS recordings ---

const FLEURS = "https://huggingface.co/datasets/google/fleurs/resolve/main/data";

/** Reads the first `count` files of a .tar.gz stream whose names `wanted` accepts. */
async function firstFiles(url, wanted, count) {
  const response = await fetch(url);
  const gunzip = createGunzip();
  const files = new Map();
  let buffer = Buffer.alloc(0);
  const reader = response.body.getReader();
  const done = new Promise((resolve, reject) => {
    gunzip.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 512) {
        const name = buffer.toString("utf8", 0, 100).replace(/\0.*$/s, "");
        if (!name) {
          resolve();
          return;
        }
        const size = parseInt(buffer.toString("utf8", 124, 136).replace(/\0.*$/s, "").trim(), 8);
        const total = 512 + Math.ceil(size / 512) * 512;
        if (buffer.length < total) break;
        const base = name.split("/").pop();
        if (wanted(base)) files.set(base, buffer.subarray(512, 512 + size));
        buffer = buffer.subarray(total);
        if (files.size >= count) {
          resolve();
          return;
        }
      }
    });
    gunzip.on("error", reject);
    gunzip.on("end", resolve);
  });
  void (async () => {
    for (;;) {
      if (files.size >= count) break;
      const { value, done: end } = await reader.read();
      if (end) break;
      if (!gunzip.write(value)) await new Promise((r) => gunzip.once("drain", r));
    }
    gunzip.end();
  })().catch(() => undefined);
  await done;
  await reader.cancel().catch(() => undefined);
  gunzip.destroy();
  return files;
}

/** One 16-bit mono WAV from several (16-bit or float, any channels), with `gap` s of silence between. */
function joinWavs(wavs, gap) {
  let rate = 0;
  const parts = [];
  for (const wav of wavs) {
    let format = 1;
    let channels = 1;
    let bits = 16;
    let at = 12;
    while (at + 8 <= wav.length) {
      const id = wav.toString("ascii", at, at + 4);
      const size = Math.min(wav.readUInt32LE(at + 4), wav.length - at - 8);
      if (id === "fmt ") {
        format = wav.readUInt16LE(at + 8);
        channels = wav.readUInt16LE(at + 10);
        rate ||= wav.readUInt32LE(at + 12);
        bits = wav.readUInt16LE(at + 22);
        if (format === 0xfffe) format = wav.readUInt16LE(at + 32);
      }
      if (id === "data") {
        const bytes = bits / 8;
        const frames = Math.floor(size / (bytes * channels));
        const out = Buffer.alloc(frames * 2);
        for (let f = 0; f < frames; f++) {
          let sum = 0;
          for (let c = 0; c < channels; c++) {
            const p = at + 8 + (f * channels + c) * bytes;
            sum +=
              format === 3
                ? wav.readFloatLE(p)
                : bits === 32
                  ? wav.readInt32LE(p) / 2 ** 31
                  : wav.readInt16LE(p) / 32768;
          }
          out.writeInt16LE(
            Math.max(-32768, Math.min(32767, Math.round((sum / channels) * 32767))),
            f * 2,
          );
        }
        parts.push(out);
      }
      at += 8 + size + (size % 2);
    }
    parts.push(Buffer.alloc(Math.round(gap * rate) * 2));
  }
  const data = Buffer.concat(parts);
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

async function fleurs(config, name, count) {
  if (existsSync(join(out, `${name}.wav`))) return;
  const tsv = await (await fetch(`${FLEURS}/${config}/dev.tsv`)).text();
  const rows = tsv
    .trim()
    .split("\n")
    .map((line) => line.split("\t"));
  const text = new Map(rows.map((r) => [r[1], r[2]]));
  const files = await firstFiles(`${FLEURS}/${config}/audio/dev.tar.gz`, (f) => text.has(f), count);
  const names = [...files.keys()];
  writeFileSync(
    join(out, `${name}.wav`),
    joinWavs(
      names.map((n) => files.get(n)),
      0.5,
    ),
  );
  writeFileSync(join(out, `${name}.txt`), `${names.map((n) => text.get(n)).join("\n")}\n`);
  console.log(
    `${name}.wav: ${names.length} recordings, ${seconds(join(out, `${name}.wav`)).toFixed(1)} s`,
  );
}

await fleurs("hi_in", "hi-fleurs", 12);
await fleurs("ar_eg", "ar-fleurs", 12);
await english();
