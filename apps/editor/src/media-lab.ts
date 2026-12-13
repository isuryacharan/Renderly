// Test hooks for S1.6, on the editor's own origin so it shares browser storage with the app.
// Dev only: media-lab.html is not part of the build. scripts/media-e2e.mjs drives `window.mediaLab`.
//
// "Outside" files (a stand-in for the user's disk) live in browser storage under outside/, so the
// tests can move and delete them the way a person would in a file manager.

import { createId, newProject, type Command } from "@renderly/core";
import { createProber, type ProbeResult } from "@renderly/media";
import {
  browserRoot,
  createProject,
  importMedia,
  ProjectSession,
  relinkFromFolder,
  relinkMedia,
  resolveMedia,
  subdir,
} from "@renderly/storage";
import {
  ALL_FORMATS,
  AudioBufferSink,
  AudioBufferSource,
  BlobSource,
  BufferTarget,
  CanvasSource,
  EncodedPacketSink,
  Input,
  Output,
  Mp4OutputFormat,
  QUALITY_LOW,
  VideoSampleSink,
  WebMOutputFormat,
} from "mediabunny";

/** S9.1: bars of the frame number drawn across the top quarter of a test picture. */
const CODE_BITS = 12;

/** Reads the frame number drawn by `makeLongGop` from a picture drawn at `width` × `height`. */
function readCode(ctx: OffscreenCanvasRenderingContext2D, width: number, height: number): number {
  let code = 0;
  for (let bit = 0; bit < CODE_BITS; bit++) {
    const x = Math.floor(((bit + 0.5) * width) / CODE_BITS);
    const pixel = ctx.getImageData(x, Math.floor(height / 8), 1, 1).data;
    if ((pixel[0] ?? 0) > 128) code |= 1 << bit;
  }
  return code;
}
/** Corner colours of the beeps clip's frames, in turn (test media only, not interface colours). */ const CORNER_COLOURS =
  ["#ff0000", "#00ff00", "#0000ff", "#ffffff", "#000000"];

let session: ProjectSession | null = null;
const prober = createProber();
const probe = (file: Blob): Promise<ProbeResult> => prober.probe(file);

async function outside(path = ""): Promise<FileSystemDirectoryHandle> {
  let dir = await subdir(await navigator.storage.getDirectory(), "outside");
  for (const part of path.split("/").filter(Boolean)) dir = await subdir(dir, part);
  return dir;
}

async function outsideFile(path: string): Promise<FileSystemFileHandle> {
  const parts = path.split("/");
  return (await outside(parts.slice(0, -1).join("/"))).getFileHandle(parts.at(-1) ?? "");
}

function need(): ProjectSession {
  if (!session) throw new Error("No project open");
  return session;
}

let proberRestarts = 0;
prober.onRestart(() => proberRestarts++);

const mediaLab = {
  /**
   * Worker-kill check (decision 0022): imports `paths` and, as soon as a probe job is out, ends
   * the busiest probe worker the way a crash does. The import must still finish.
   */
  async importWhileKillingProber(paths: string[]) {
    let killed = false;
    const watch = setInterval(() => {
      if (killed || prober.pending === 0) return;
      killed = true;
      prober.testKill();
    }, 1);
    try {
      const result = await mediaLab.importOutside(paths);
      return { ...result, killed, restarts: proberRestarts };
    } finally {
      clearInterval(watch);
    }
  },

  /** Empties the projects and the outside folder. */
  async reset(): Promise<void> {
    await session?.close();
    session = null;
    const opfs = await navigator.storage.getDirectory();
    for (const name of ["projects", "outside"])
      await opfs.removeEntry(name, { recursive: true }).catch(() => undefined);
  },

  /** Encodes a short WebM (VP9 picture with a frame counter, Opus tone) into outside/<path>. */
  /**
   * A test clip: frames numbered and coloured, and a 440 Hz tone at 0.2, or with `beeps` silence
   * with a 20 ms 1 kHz beep at 0.5 at every whole second (sync checks).
   */
  async makeClip(path: string, seconds = 1, label = path, beeps = false): Promise<number> {
    const canvas = new OffscreenCanvas(320, 180);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("No 2D context");
    const target = new BufferTarget();
    const output = new Output({ format: new WebMOutputFormat(), target });
    // A keyframe every half second, so timeline filmstrips have distinct pictures to show.
    const video = new CanvasSource(canvas, {
      codec: "vp9",
      bitrate: QUALITY_LOW,
      keyFrameInterval: 0.5,
    });
    const audio = new AudioBufferSource({ codec: "opus", bitrate: QUALITY_LOW });
    output.addVideoTrack(video, { frameRate: 30 });
    output.addAudioTrack(audio);
    await output.start();
    const fps = 30;
    for (let i = 0; i < seconds * fps; i++) {
      ctx.fillStyle = `hsl(${(i * 7) % 360} 60% 40%)`;
      ctx.fillRect(0, 0, 320, 180);
      ctx.fillStyle = "white";
      ctx.font = "24px sans-serif";
      ctx.fillText(`${label} ${i}`, 16, 96);
      if (beeps) {
        // The export checks tell frames apart by the corner (`inspect`'s patch 4-8 px in). The
        // hue moves only 7° a frame, less than a software codec's colour shift (CI has no
        // hardware video), so the corner cycles through five far-apart colours: any frame differs
        // from the two on either side of it by 255 in some channel.
        ctx.fillStyle = CORNER_COLOURS[i % CORNER_COLOURS.length] ?? "black";
        ctx.fillRect(0, 0, 32, 32);
      }
      await video.add(i / fps, 1 / fps);
    }
    const rate = 48_000;
    const buffer = new AudioBuffer({
      length: rate * seconds,
      numberOfChannels: 1,
      sampleRate: rate,
    });
    const samples = buffer.getChannelData(0);
    for (let i = 0; i < samples.length; i++)
      samples[i] = beeps
        ? i % rate < rate / 50
          ? 0.5 * Math.sin((2 * Math.PI * 1000 * i) / rate)
          : 0
        : 0.2 * Math.sin((2 * Math.PI * 440 * i) / rate);
    await audio.add(buffer);
    await output.finalize();
    const bytes = target.buffer;
    if (!bytes) throw new Error("Encoding produced nothing");
    const parts = path.split("/");
    const dir = await outside(parts.slice(0, -1).join("/"));
    const writable = await (
      await dir.getFileHandle(parts.at(-1) ?? "", { create: true })
    ).createWritable();
    await writable.write(bytes);
    await writable.close();
    return bytes.byteLength;
  },

  /**
   * S9.5: a clip whose motion is known. A bright disc crosses a patterned ground at 8 px a frame,
   * the ground goes the other way at 2, and from `cutAt` (a frame) on the picture is of another
   * scene. Its sound is a tone rising from 400 Hz by 400 Hz a second, so backwards is not forwards.
   */
  async makeMotionClip(path: string, seconds = 2, cutAt = Infinity): Promise<void> {
    const [width, height, fps] = [640, 360, 30];
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("No 2D context");
    const ground = (hue: number) => {
      const tile = new OffscreenCanvas(width * 2, height);
      const c = tile.getContext("2d") as OffscreenCanvasRenderingContext2D;
      c.fillStyle = `hsl(${hue} 40% 24%)`;
      c.fillRect(0, 0, width * 2, height);
      // Blobs at places that look random and are the same every time.
      for (let i = 0; i < 500; i++) {
        const at = (k: number) => ((Math.imul(i + 1, k) >>> 0) % 10_007) / 10_007;
        c.fillStyle = `hsl(${hue + 60 * at(7919)} 45% ${12 + 34 * at(104_729)}%)`;
        c.beginPath();
        c.arc(at(2_654_435_761) * width * 2, at(40_503_001) * height, 4 + 22 * at(611_953), 0, 7);
        c.fill();
      }
      return tile;
    };
    const scenes = [ground(210), ground(20)];
    const target = new BufferTarget();
    const output = new Output({ format: new WebMOutputFormat(), target });
    const video = new CanvasSource(canvas, { codec: "vp9", bitrate: 6e6, keyFrameInterval: 1 });
    const audio = new AudioBufferSource({ codec: "opus", bitrate: QUALITY_LOW });
    output.addVideoTrack(video, { frameRate: fps });
    output.addAudioTrack(audio);
    await output.start();
    for (let i = 0; i < seconds * fps; i++) {
      const second = i >= cutAt;
      ctx.drawImage(scenes[second ? 1 : 0] as OffscreenCanvas, -2 * i, 0);
      ctx.fillStyle = "white";
      ctx.beginPath();
      ctx.arc(60 + 8 * (second ? i - cutAt : i), second ? 100 : 180, 30, 0, 7);
      ctx.fill();
      await video.add(i / fps, 1 / fps);
    }
    const rate = 48_000;
    const buffer = new AudioBuffer({
      length: rate * seconds,
      numberOfChannels: 1,
      sampleRate: rate,
    });
    const samples = buffer.getChannelData(0);
    for (let i = 0; i < samples.length; i++) {
      const t = i / rate;
      samples[i] = 0.4 * Math.sin(2 * Math.PI * (400 * t + 200 * t * t));
    }
    await audio.add(buffer);
    await output.finalize();
    if (!target.buffer) throw new Error("Encoding produced nothing");
    const handle = await (await outside("")).getFileHandle(path, { create: true });
    const writable = await handle.createWritable();
    await writable.write(target.buffer);
    await writable.close();
  },

  /**
   * S4.8: a video of speech, the M4 exit's: a 320×180 VP9 picture (a slow colour sweep, numbered
   * frames) as long as the sound at `wavUrl` (test media, resampled to 48 kHz), with that sound as
   * Opus, into outside/<path>. Returns its length in seconds.
   */
  async makeSpeechVideo(path: string, wavUrl: string): Promise<number> {
    const wav = await (await fetch(wavUrl)).arrayBuffer();
    const decoded = await new OfflineAudioContext(1, 1, 48_000).decodeAudioData(wav);
    const seconds = decoded.duration;
    const canvas = new OffscreenCanvas(320, 180);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("No 2D context");
    const target = new BufferTarget();
    const output = new Output({ format: new WebMOutputFormat(), target });
    const video = new CanvasSource(canvas, {
      codec: "vp9",
      bitrate: QUALITY_LOW,
      keyFrameInterval: 1,
    });
    const audio = new AudioBufferSource({ codec: "opus", bitrate: QUALITY_LOW });
    output.addVideoTrack(video, { frameRate: 30 });
    output.addAudioTrack(audio);
    await output.start();
    const frames = Math.ceil(seconds * 30);
    for (let i = 0; i < frames; i++) {
      ctx.fillStyle = `hsl(${(200 + i) % 360} 45% 35%)`;
      ctx.fillRect(0, 0, 320, 180);
      ctx.fillStyle = "white";
      ctx.font = "20px sans-serif";
      ctx.fillText(`${path} ${i}`, 16, 40);
      await video.add(i / 30, 1 / 30);
    }
    await audio.add(decoded);
    await output.finalize();
    const bytes = target.buffer;
    if (!bytes) throw new Error("Encoding produced nothing");
    const writable = await (
      await (await outside()).getFileHandle(path, { create: true })
    ).createWritable();
    await writable.write(bytes);
    await writable.close();
    return seconds;
  },

  /** Writes outside/<path> from base64 (media made by the test runner, e.g. with ffmpeg). */
  async writeBase64(path: string, base64: string): Promise<number> {
    const text = atob(base64);
    const bytes = new Uint8Array(text.length);
    for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
    const dir = await outside();
    const writable = await (await dir.getFileHandle(path, { create: true })).createWritable();
    await writable.write(bytes);
    await writable.close();
    return bytes.byteLength;
  },

  async writeGarbage(path: string): Promise<void> {
    const dir = await outside();
    const writable = await (await dir.getFileHandle(path, { create: true })).createWritable();
    await writable.write(new TextEncoder().encode("this is not a video ".repeat(1000)));
    await writable.close();
  },

  /** Moves an outside file the way a file manager does: the old place is gone. */
  async moveOutside(from: string, to: string): Promise<void> {
    const file = await (await outsideFile(from)).getFile();
    const parts = to.split("/");
    const dir = await outside(parts.slice(0, -1).join("/"));
    const writable = await (
      await dir.getFileHandle(parts.at(-1) ?? "", { create: true })
    ).createWritable();
    await file.stream().pipeTo(writable);
    const fromParts = from.split("/");
    await (await outside(fromParts.slice(0, -1).join("/"))).removeEntry(fromParts.at(-1) ?? "");
  },

  async createProject(name: string): Promise<string> {
    return createProject(await browserRoot(), newProject(name));
  },

  async open(folder: string): Promise<string> {
    await session?.close();
    session = await ProjectSession.open(await subdir(await browserRoot(), folder, false), {
      autosave: { debounce: 0 },
    });
    return session.role;
  },

  async close(): Promise<void> {
    await session?.close();
    session = null;
  },

  /** Imports outside files by handle (linked), or copied with copy: true. */
  async importOutside(paths: string[], copy = false) {
    const s = need();
    const sources = await Promise.all(
      paths.map(async (path) => ({ handle: await outsideFile(path) })),
    );
    const progress: number[] = [];
    const result = await importMedia(s, sources, probe, {
      copy,
      onProgress: (p) => p.copying && progress.push(p.copying.share),
    });
    await s.autosave?.flush();
    return {
      imported: result.imported.map((m) => ({
        id: m.id,
        name: m.name,
        link: m.link,
        path: m.path,
        video: m.video,
        audio: m.audio,
        duration: m.duration,
      })),
      failed: result.failed,
      progressSteps: progress.length,
      lastProgress: progress.at(-1) ?? null,
    };
  },

  /** Imports the files chosen in #files, measuring time and heap; linking is skipped (see below). */
  async importChosen() {
    const s = need();
    const input = document.getElementById("files") as HTMLInputElement;
    const files = [...(input.files ?? [])];
    const memory = () =>
      (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory
        ?.usedJSHeapSize ?? 0;
    let peak = memory();
    const before = peak;
    const sampler = setInterval(() => (peak = Math.max(peak, memory())), 20);
    const started = performance.now();
    // Files from an <input> have no handle to keep; storing one is a single IndexedDB write per
    // file, so this measures everything else an import does: probe, fingerprint, thumbnail, command.
    const result = await importMedia(
      s,
      files.map((file) => ({ file })),
      probe,
      {
        copy: false,
        link: async () => undefined,
      },
    );
    const ms = performance.now() - started;
    clearInterval(sampler);
    peak = Math.max(peak, memory());
    return {
      ms,
      files: files.length,
      bytes: files.reduce((n, f) => n + f.size, 0),
      imported: result.imported.length,
      failed: result.failed,
      heapBeforeMB: before / 1e6,
      heapPeakMB: peak / 1e6,
    };
  },

  /** Adds `count` one-second clips of a media item on a new video track. */
  addClips(mediaId: string, count: number): string[] {
    const s = need();
    const sequence = s.store.project.sequences[0];
    if (!sequence) throw new Error("No sequence");
    const track = createId();
    const run = (command: Command) => {
      const result = s.store.dispatch(command);
      if (!result.ok) throw new Error(result.error.message);
    };
    run({ type: "track.add", payload: { sequence: sequence.id, id: track, kind: "video" } });
    const ids = Array.from({ length: count }, () => createId());
    run({
      type: "clip.add",
      payload: {
        track,
        clips: ids.map((id, i) => ({
          id,
          media: mediaId,
          start: i * 705_600_000,
          duration: 705_600_000 / 2,
        })),
      },
    });
    return ids;
  },

  /** Every media item and whether its file can be read now. */
  async statuses() {
    const s = need();
    return Promise.all(
      s.store.project.media.map(async (item) => {
        const status = await resolveMedia(s.dir, s.store.project.id, item);
        return {
          id: item.id,
          name: item.name,
          status: status.status,
          reason: status.status === "offline" ? status.reason : null,
        };
      }),
    );
  },

  /** Clips whose media can be read, and clips whose media cannot. */
  async clipStates() {
    const s = need();
    const states = new Map((await mediaLab.statuses()).map((m) => [m.id, m.status]));
    const clips = s.store.project.sequences.flatMap((q) => q.tracks.flatMap((t) => t.clips));
    const withMedia = clips.filter((c) => c.media !== undefined);
    return {
      online: withMedia.filter((c) => states.get(c.media ?? "") === "online").length,
      offline: withMedia.filter((c) => states.get(c.media ?? "") !== "online").length,
    };
  },

  async relinkFromOutside(folder: string): Promise<string[]> {
    const s = need();
    const offline = (await mediaLab.statuses())
      .filter((m) => m.status === "offline")
      .map((m) => m.id);
    const items = s.store.project.media.filter((m) => offline.includes(m.id));
    return relinkFromFolder(s.store.project.id, items, await outside(folder));
  },

  async relinkOne(mediaId: string, path: string) {
    const s = need();
    const item = s.store.project.media.find((m) => m.id === mediaId);
    if (!item) throw new Error("No such media");
    return relinkMedia(s.store.project.id, item, await outsideFile(path));
  },

  /** Whether outside/<path> exists (an export cancelled must leave none). */
  async exists(path: string): Promise<boolean> {
    try {
      await outsideFile(path);
      return true;
    } catch {
      return false;
    }
  },

  /** The bytes of outside/<path> as base64 (small exported files, for ffprobe in the runner). */
  async base64(path: string): Promise<string> {
    const bytes = new Uint8Array(await (await (await outsideFile(path)).getFile()).arrayBuffer());
    let text = "";
    for (let i = 0; i < bytes.length; i += 0x8000)
      text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(text);
  },

  /**
   * S2.8: decodes an exported file in outside/<path>. Returns its tracks' frame count and
   * durations, each frame's colour at the top-left corner and a 16×9 thumbnail (to compare two
   * exports), and where the sound's beeps start (the first sample above 0.1 after 0.1 s of quiet).
   */
  async inspectExport(path: string) {
    const file = await (await outsideFile(path)).getFile();
    const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
    const format = (await input.getFormat()).name;
    const video = await input.getPrimaryVideoTrack();
    const audio = await input.getPrimaryAudioTrack();
    const result = {
      format,
      bytes: file.size,
      video: null as null | {
        codec: string | null;
        width: number;
        height: number;
        frames: number;
        packets: number;
        first: number;
        duration: number;
        corners: number[][];
        thumbs: number[][];
      },
      audio: null as null | {
        codec: string | null;
        sampleRate: number;
        channels: number;
        duration: number;
        beeps: number[];
      },
    };
    if (video) {
      let packets = 0;
      for await (const packet of new EncodedPacketSink(video).packets()) {
        void packet;
        packets++;
      }
      const corners: number[][] = [];
      const thumbs: number[][] = [];
      const canvas = new OffscreenCanvas(16, 9);
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) throw new Error("No 2D context");
      const corner = new OffscreenCanvas(1, 1).getContext("2d", { willReadFrequently: true });
      if (!corner) throw new Error("No 2D context");
      for await (const sample of new VideoSampleSink(video).samples()) {
        // The corner: the patch 4 to 8 px in on a 320-wide picture (the test clips' size), at any
        // size, averaged to one pixel.
        const frame = sample.toVideoFrame();
        const at = (frame.displayWidth * 4) / 320;
        corner.drawImage(frame, at, at, at, at, 0, 0, 1, 1);
        frame.close();
        corners.push([...corner.getImageData(0, 0, 1, 1).data.subarray(0, 3)]);
        sample.draw(ctx, 0, 0, 16, 9);
        const data = ctx.getImageData(0, 0, 16, 9).data;
        thumbs.push([...data].filter((_, i) => i % 4 !== 3));
        sample.close();
      }
      result.video = {
        codec: video.codec,
        width: video.displayWidth,
        height: video.displayHeight,
        frames: corners.length,
        packets,
        first: await video.getFirstTimestamp(),
        duration: await video.computeDuration(),
        corners,
        thumbs,
      };
    }
    if (audio) {
      const beeps: number[] = [];
      let quiet = Infinity;
      let rate = audio.sampleRate;
      for await (const { buffer, timestamp } of new AudioBufferSink(audio).buffers()) {
        rate = buffer.sampleRate;
        const left = buffer.getChannelData(0);
        for (let i = 0; i < left.length; i++) {
          if (Math.abs(left[i] ?? 0) > 0.1) {
            if (quiet >= rate / 10) beeps.push(timestamp + i / rate);
            quiet = 0;
          } else quiet++;
        }
      }
      result.audio = {
        codec: audio.codec,
        sampleRate: rate,
        channels: audio.numberOfChannels,
        duration: await audio.computeDuration(),
        beeps,
      };
    }
    input.dispose();
    return result;
  },

  /**
   * S4.8: the exported file outside/<path>'s frame at `seconds`, drawn at `width` × `height`, as
   * RGBA rows top first in base64 (the M4 exit compares it with the preview's frame).
   */
  async frameAt(path: string, seconds: number, width: number, height: number): Promise<string> {
    const file = await (await outsideFile(path)).getFile();
    const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
    try {
      const video = await input.getPrimaryVideoTrack();
      if (!video) throw new Error(`${path} has no video`);
      const sample = await new VideoSampleSink(video).getSample(seconds);
      if (!sample) throw new Error(`${path} has no frame at ${seconds} s`);
      const canvas = new OffscreenCanvas(width, height);
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) throw new Error("No 2D context");
      sample.draw(ctx, 0, 0, width, height);
      sample.close();
      const bytes = new Uint8Array(ctx.getImageData(0, 0, width, height).data.buffer);
      let text = "";
      for (let i = 0; i < bytes.length; i += 0x8000)
        text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return btoa(text);
    } finally {
      input.dispose();
    }
  },

  /** S4.8: the text of outside/<path> (a subtitle file written next to an export). */
  async readText(path: string): Promise<string> {
    return (await (await outsideFile(path)).getFile()).text();
  },

  /**
   * S9.1: a long-GOP H.264 MP4 (a keyframe every `gop` seconds) at `width` × `height` and `fps`,
   * each frame's number drawn as bars across its top quarter, with a 440 Hz tone, into
   * outside/<path>. With `sweep` the tone says where in the file it is: 400 Hz and 200 Hz more
   * every second (S9.6). Returns its size in bytes.
   */
  async makeLongGop(
    path: string,
    options: {
      seconds: number;
      width: number;
      height: number;
      fps: number;
      gop: number;
      sweep?: boolean;
    },
  ): Promise<number> {
    const { seconds, width, height, fps, gop } = options;
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("No 2D context");
    const target = new BufferTarget();
    const output = new Output({ format: new Mp4OutputFormat(), target });
    const video = new CanvasSource(canvas, {
      codec: "avc",
      bitrate: 8_000_000,
      keyFrameInterval: gop,
    });
    const audio = new AudioBufferSource({ codec: "opus", bitrate: QUALITY_LOW });
    output.addVideoTrack(video, { frameRate: fps });
    output.addAudioTrack(audio);
    await output.start();
    for (let i = 0; i < seconds * fps; i++) {
      ctx.fillStyle = `hsl(${(i * 5) % 360} 50% 40%)`;
      ctx.fillRect(0, 0, width, height);
      for (let bit = 0; bit < CODE_BITS; bit++) {
        ctx.fillStyle = i & (1 << bit) ? "#ffffff" : "#000000";
        ctx.fillRect((bit * width) / CODE_BITS, 0, width / CODE_BITS, height / 4);
      }
      ctx.fillStyle = "white";
      ctx.font = `${Math.round(height / 6)}px sans-serif`;
      ctx.fillText(String(i), width / 10, (height * 2) / 3);
      await video.add(i / fps, 1 / fps);
    }
    const rate = 48_000;
    const buffer = new AudioBuffer({
      length: rate * seconds,
      numberOfChannels: 1,
      sampleRate: rate,
    });
    const samples = buffer.getChannelData(0);
    for (let i = 0; i < samples.length; i++) {
      const t = i / rate;
      // The sweep's phase is the integral of its 400 + 200 t Hz.
      samples[i] = 0.2 * Math.sin(2 * Math.PI * (options.sweep ? 400 * t + 100 * t * t : 440 * t));
    }
    await audio.add(buffer);
    await output.finalize();
    const bytes = target.buffer;
    if (!bytes) throw new Error("Encoding produced nothing");
    const parts = path.split("/");
    const dir = await outside(parts.slice(0, -1).join("/"));
    const writable = await (
      await dir.getFileHandle(parts.at(-1) ?? "", { create: true })
    ).createWritable();
    await writable.write(bytes);
    await writable.close();
    return bytes.byteLength;
  },

  /** S9.6: the frame number `makeLongGop` drew, read from every frame of outside/<path>. */
  async readNumbers(path: string): Promise<number[]> {
    const file = await (await outsideFile(path)).getFile();
    const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
    const video = await input.getPrimaryVideoTrack();
    if (!video) throw new Error("no video");
    const canvas = new OffscreenCanvas(320, 180);
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("No 2D context");
    const numbers: number[] = [];
    for await (const sample of new VideoSampleSink(video).samples()) {
      sample.draw(ctx, 0, 0, 320, 180);
      numbers.push(readCode(ctx, 320, 180));
      sample.close();
    }
    input.dispose();
    return numbers;
  },

  /**
   * S9.1: compares outside/<source> with a proxy at `proxyPath` (from the browser storage root):
   * frame counts, each frame's time since the first against the source's, key packets, size,
   * rotation, and the frame number read from every proxy frame against the source frame's.
   */
  async compareProxy(source: string, proxyPath: string, from = 0) {
    let dir = await navigator.storage.getDirectory();
    const parts = proxyPath.split("/");
    for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part);
    let proxyFile: Blob = await (await dir.getFileHandle(parts.at(-1) ?? "")).getFile();
    // A reverse copy (S9.5) is an analysis cache entry: the video follows the entry's header.
    if (proxyPath.endsWith(".entry")) {
      const head = new DataView(await proxyFile.slice(0, 8).arrayBuffer());
      proxyFile = proxyFile.slice(8 + head.getUint32(4, true));
    }
    const sourceFile = await (await outsideFile(source)).getFile();
    const open = async (file: Blob) => {
      const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
      const video = await input.getPrimaryVideoTrack();
      if (!video) throw new Error("no video");
      const first = await video.getFirstTimestamp();
      const times: number[] = [];
      let keys = 0;
      for await (const packet of new EncodedPacketSink(video).packets(undefined, undefined, {
        metadataOnly: true,
      })) {
        times.push(packet.timestamp - first);
        if (packet.type === "key") keys++;
      }
      times.sort((a, b) => a - b);
      return { input, video, times, keys };
    };
    const a = await open(sourceFile);
    const b = await open(proxyFile);
    // A copy of the stretch from `from` seconds on: its frames against the source's from there.
    const skipped = a.times.findIndex((t) => t >= from - 1e-6);
    a.times = a.times.slice(skipped).map((t) => t - from);
    let maxTimeDiff = 0;
    for (let i = 0; i < Math.min(a.times.length, b.times.length); i++)
      maxTimeDiff = Math.max(maxTimeDiff, Math.abs((a.times[i] ?? 0) - (b.times[i] ?? 0)));
    // Frame numbers: every proxy frame read at its own size.
    const width = b.video.codedWidth;
    const height = b.video.codedHeight;
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) throw new Error("No 2D context");
    let index = 0;
    let codesWrong = 0;
    for await (const sample of new VideoSampleSink(b.video).samples()) {
      const frame = sample.toVideoFrame();
      ctx.drawImage(frame, 0, 0, width, height);
      frame.close();
      sample.close();
      if (readCode(ctx, width, height) !== (index + skipped) % (1 << CODE_BITS)) codesWrong++;
      index++;
    }
    const result = {
      sourceFrames: a.times.length,
      proxyFrames: b.times.length,
      decoded: index,
      maxTimeDiff,
      proxyKeys: b.keys,
      sourceKeys: a.keys,
      width,
      height,
      sourceRotation: await a.video.getRotation(),
      proxyRotation: await b.video.getRotation(),
      sourceTimescale: await a.video.getTimeResolution(),
      proxyTimescale: await b.video.getTimeResolution(),
      codesWrong,
      bytes: proxyFile.size,
      sourceBytes: sourceFile.size,
    };
    a.input.dispose();
    b.input.dispose();
    return result;
  },

  /** S9.1: SHA-256 of outside/<path> in hex (byte-identical exports). */
  async sha256(path: string): Promise<string> {
    const file = await (await outsideFile(path)).getFile();
    // Test files only: small exports, read whole to hash.
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", await file.arrayBuffer()));
    return [...digest].map((b) => b.toString(16).padStart(2, "0")).join("");
  },

  dispatch(command: Command) {
    return need().store.dispatch(command);
  },

  media() {
    return need().store.project.media.map((m) => ({ id: m.id, name: m.name }));
  },
};

Object.assign(window, { mediaLab, labReadyAt: performance.now() });
