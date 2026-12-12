// What this machine's browser allows an export to run side by side (S9.4, decision 0051): how many
// video encoder and decoder sessions and WebGL contexts open at once, and how encoding and drawing
// throughput grows with the number of workers. Used to choose the worker limits; not a test.
//
//   node scripts/export-limits.mjs [--browser msedge|chrome]

/* global VideoDecoder, VideoEncoder, VideoFrame, OffscreenCanvas, Worker -- used in the page */

import { createServer } from "node:http";
import { chromium } from "playwright-core";

const at = process.argv.indexOf("--browser");
const channel = at > 0 ? process.argv[at + 1] : "msedge";
const PORT = Number(process.env.PORT ?? 6599);

/** Runs in a worker: encodes `frames` synthetic GL-drawn frames, or counts sessions. */
const WORKER = `
const shader = (gl, type, text) => { const s = gl.createShader(type); gl.shaderSource(s, text); gl.compileShader(s); return s; };
function scene(width, height) {
  const canvas = new OffscreenCanvas(width, height);
  const gl = canvas.getContext("webgl2", { antialias: false, alpha: false, preserveDrawingBuffer: true });
  if (!gl) return null;
  const p = gl.createProgram();
  gl.attachShader(p, shader(gl, gl.VERTEX_SHADER, "#version 300 es\\nvoid main(){vec2 v=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(v*2.-1.,0.,1.);}"));
  gl.attachShader(p, shader(gl, gl.FRAGMENT_SHADER, "#version 300 es\\nprecision highp float;uniform float t;out vec4 o;void main(){vec2 u=gl_FragCoord.xy/200.;float n=sin(u.x*3.+t)*cos(u.y*5.-t*1.3)+sin(length(u)*9.+t*2.);o=vec4(.5+.5*sin(n+vec3(0.,2.,4.)),1.);}"));
  gl.linkProgram(p); gl.useProgram(p);
  const t = gl.getUniformLocation(p, "t");
  return { canvas, gl, draw(k) { gl.uniform1f(t, k / 30); gl.drawArrays(gl.TRIANGLES, 0, 3); } };
}
onmessage = async ({ data }) => {
  const { width, height, frames, accel, encode, codec } = data;
  try {
    const s = scene(width, height);
    if (!s) throw new Error("no context");
    let error = null, packets = 0, bytes = 0;
    const encoder = encode && new VideoEncoder({ output: (c) => { packets++; bytes += c.byteLength; }, error: (e) => (error = e) });
    if (encoder) encoder.configure({ codec, width, height, bitrate: width * height * 4, framerate: 30, hardwareAcceleration: accel });
    // Warm: the encoder is running before the clock starts.
    s.draw(0);
    if (encoder) { const f = new VideoFrame(s.canvas, { timestamp: 0 }); encoder.encode(f, { keyFrame: true }); f.close(); await encoder.flush(); }
    if (error) throw error;
    postMessage({ ready: true });
    await new Promise((r) => (onmessage = r));
    const t0 = performance.now();
    for (let k = 1; k <= frames; k++) {
      s.draw(k);
      if (encoder) {
        const f = new VideoFrame(s.canvas, { timestamp: Math.round(k * 1e6 / 30) });
        encoder.encode(f, { keyFrame: k % 60 === 1 });
        f.close();
        while (encoder.encodeQueueSize >= 4 && !error) await new Promise((r) => encoder.addEventListener("dequeue", r, { once: true }));
      }
      if (error) throw error;
    }
    if (encoder) await encoder.flush();
    else { const px = new Uint8Array(4); s.gl.readPixels(0, 0, 1, 1, s.gl.RGBA, s.gl.UNSIGNED_BYTE, px); }
    postMessage({ ms: performance.now() - t0, packets, bytes });
    encoder && encoder.close();
  } catch (e) { postMessage({ error: String(e) }); }
};`;

const server = createServer((_, res) => {
  res.setHeader("content-type", "text/html");
  res.setHeader("cross-origin-opener-policy", "same-origin");
  res.setHeader("cross-origin-embedder-policy", "require-corp");
  res.end("<!doctype html><title>limits</title>");
}).listen(PORT);
const browser = await chromium.launch({ channel, headless: true });
const page = await browser.newPage();
await page.goto(`http://localhost:${PORT}/`);

const run = (n, options) =>
  page.evaluate(
    async ({ n, options, WORKER }) => {
      const url = URL.createObjectURL(new Blob([WORKER], { type: "text/javascript" }));
      const workers = Array.from({ length: n }, () => new Worker(url));
      const next = (w) => new Promise((r) => (w.onmessage = (e) => r(e.data)));
      const ready = await Promise.all(
        workers.map((w) => {
          const p = next(w);
          w.postMessage(options);
          return p;
        }),
      );
      const ok = workers.filter((_, i) => ready[i].ready);
      const t0 = performance.now();
      const done = await Promise.all(
        ok.map((w) => {
          const p = next(w);
          w.postMessage(0);
          return p;
        }),
      );
      const ms = performance.now() - t0;
      for (const w of workers) w.terminate();
      return {
        started: ok.length,
        errors: [...new Set([...ready, ...done].flatMap((r) => (r.error ? [r.error] : [])))],
        fps: Math.round((ok.length * options.frames * 1000) / ms),
      };
    },
    { n, options, WORKER },
  );

const sizes = [
  ["1080p", 1920, 1080, 300, "avc1.64002a"],
  ["2160p", 3840, 2160, 120, "avc1.640034"],
];
for (const [name, width, height, frames, codec] of sizes)
  for (const mode of ["draw only", "prefer-hardware", "prefer-software"])
    for (const n of [1, 2, 3, 4, 6, 8]) {
      const encode = mode !== "draw only";
      const r = await run(n, { width, height, frames, codec, encode, accel: encode ? mode : "" });
      console.log(
        `${name} ${mode} × ${n}: ${r.started} started, ${r.fps} frames/s in total`,
        ...r.errors,
      );
    }

// Sessions open at once, each having really coded a frame.
const sessions = await page.evaluate(async () => {
  const out = {};
  for (const accel of ["prefer-hardware", "prefer-software"]) {
    const encoders = [];
    let failure = "";
    for (let i = 0; i < 40 && !failure; i++) {
      const e = new VideoEncoder({ output() {}, error: (x) => (failure = String(x)) });
      e.configure({
        codec: "avc1.64002a",
        width: 1920,
        height: 1080,
        bitrate: 8e6,
        hardwareAcceleration: accel,
      });
      const c = new OffscreenCanvas(1920, 1080);
      c.getContext("2d").fillRect(0, 0, 9, 9);
      const f = new VideoFrame(c, { timestamp: 0 });
      e.encode(f, { keyFrame: true });
      f.close();
      await e.flush().catch((x) => (failure ||= String(x)));
      if (!failure) encoders.push(e);
    }
    out[`encoders ${accel}`] = `${encoders.length}${failure ? ` (then ${failure})` : " or more"}`;
    for (const e of encoders) if (e.state !== "closed") e.close();
  }
  // A decoder each, fed one real key frame.
  let chunk, config;
  const e = new VideoEncoder({
    output: (c, m) => {
      chunk ??= c;
      config ??= m.decoderConfig;
    },
    error() {},
  });
  e.configure({ codec: "avc1.64002a", width: 1920, height: 1080, bitrate: 8e6 });
  const f = new VideoFrame(new OffscreenCanvas(1920, 1080).getContext("2d").canvas, {
    timestamp: 0,
  });
  e.encode(f, { keyFrame: true });
  f.close();
  await e.flush();
  e.close();
  const decoders = [];
  let failure = "";
  for (let i = 0; i < 64 && !failure; i++) {
    const d = new VideoDecoder({ output: (x) => x.close(), error: (x) => (failure = String(x)) });
    d.configure({ ...config, hardwareAcceleration: "prefer-hardware" });
    d.decode(chunk);
    await d.flush().catch((x) => (failure ||= String(x)));
    if (!failure) decoders.push(d);
  }
  out["decoders prefer-hardware"] =
    `${decoders.length}${failure ? ` (then ${failure})` : " or more"}`;
  for (const d of decoders) if (d.state !== "closed") d.close();
  // WebGL contexts: the browser drops the oldest past its limit.
  const contexts = [];
  for (let i = 0; i < 40; i++) contexts.push(new OffscreenCanvas(64, 64).getContext("webgl2"));
  await new Promise((r) => setTimeout(r, 300));
  out["WebGL contexts on one thread"] = contexts.filter((c) => c && !c.isContextLost()).length;
  return out;
});
for (const [k, v] of Object.entries(sessions)) console.log(`${k}: ${v}`);
const acrossWorkers = await page.evaluate(async () => {
  const url = URL.createObjectURL(
    new Blob([
      "let c;onmessage=()=>{if(c)postMessage(c.isContextLost());else{c=new OffscreenCanvas(64,64).getContext('webgl2');postMessage(!c);}}",
    ]),
  );
  const workers = Array.from({ length: 32 }, () => new Worker(url));
  const ask = () =>
    Promise.all(
      workers.map(
        (w) =>
          new Promise((r) => {
            w.onmessage = (e) => r(e.data);
            w.postMessage(0);
          }),
      ),
    );
  await ask();
  await new Promise((r) => setTimeout(r, 300));
  const lost = await ask();
  workers.forEach((w) => w.terminate());
  return lost.filter((x) => !x).length;
});
console.log(`WebGL contexts, one in each of 32 workers: ${acrossWorkers} alive`);
await browser.close();
server.close();
