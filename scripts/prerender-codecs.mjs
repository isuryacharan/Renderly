// What a codec does to a composited frame, for the prerender cache (S9.3, decision 0055): how far
// decoded pixels are from the frame that went in, how many bytes a frame takes, and how fast frames
// encode and decode, at 1080p and 4K. Used to choose the cache's codec; not a test.
//
//   node scripts/prerender-codecs.mjs [--browser msedge|chrome] [--only h264]
//
// The frames: real footage (the built-in packs' preview clips), magnified, under a saturated
// sharp-edged shape and per-pixel grain, which is close to the worst a cached frame can hold; and
// the same without the grain.

/* global VideoDecoder, VideoEncoder, VideoFrame, OffscreenCanvas, document -- used in the page */

import { createServer } from "node:http";
import { readdirSync, readFileSync } from "node:fs";
import { chromium } from "playwright-core";

const arg = (name) => {
  const at = process.argv.indexOf(name);
  return at > 0 ? process.argv[at + 1] : undefined;
};
const PORT = Number(process.env.PORT ?? 6599);
const FOOTAGE = new URL("../packs/previews/footage/", import.meta.url);
const clip = readdirSync(FOOTAGE).find((f) => /\.(mp4|webm)$/.test(f));

const server = createServer((req, res) => {
  res.setHeader("cross-origin-opener-policy", "same-origin");
  res.setHeader("cross-origin-embedder-policy", "require-corp");
  if (req.url === "/clip") {
    res.setHeader("content-type", clip.endsWith("webm") ? "video/webm" : "video/mp4");
    res.end(readFileSync(new URL(clip, FOOTAGE)));
    return;
  }
  res.setHeader("content-type", "text/html");
  res.end("<!doctype html><title>codecs</title>");
}).listen(PORT);
const browser = await chromium.launch({
  channel: arg("--browser") ?? "msedge",
  headless: true,
  args: ["--autoplay-policy=no-user-gesture-required"],
});
const page = await browser.newPage();
page.on("pageerror", (e) => console.log("page:", e.message));
await page.goto(`http://localhost:${PORT}/`);

const result = (options) =>
  page.evaluate(async (o) => {
    const { width, height, frames, config, key, qp, qpField, grain } = o;
    const support = await VideoEncoder.isConfigSupported(config).catch(() => null);
    if (!support?.supported) return { unsupported: true };
    // The scene: the clip's still per frame would need seeking; its frames are stepped by currentTime.
    if (!window.stills) {
      const v = document.createElement("video");
      v.muted = true;
      v.src = "/clip";
      await new Promise((r, j) => ((v.onloadeddata = r), (v.onerror = j)));
      window.stills = [];
      for (let i = 0; i < 12; i++) {
        v.currentTime = 0.1 + i / 30;
        await new Promise((r) => (v.onseeked = r));
        window.stills.push(await createImageBitmap(v));
      }
    }
    const canvas = new OffscreenCanvas(width, height);
    const gl = canvas.getContext("webgl2", {
      antialias: false,
      alpha: false,
      preserveDrawingBuffer: true,
    });
    const program = (fs) => {
      const p = gl.createProgram();
      for (const [type, text] of [
        [
          gl.VERTEX_SHADER,
          "#version 300 es\nvoid main(){vec2 v=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(v*2.-1.,0.,1.);}",
        ],
        [gl.FRAGMENT_SHADER, fs],
      ]) {
        const s = gl.createShader(type);
        gl.shaderSource(s, text);
        gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
        gl.attachShader(p, s);
      }
      gl.linkProgram(p);
      return p;
    };
    const p = program(`#version 300 es
precision highp float;precision highp int;uniform sampler2D s;uniform vec2 r;uniform int k;uniform float g;out vec4 o;
uint h(uint x){x^=x>>16;x*=0x7feb352du;x^=x>>15;x*=0x846ca68bu;x^=x>>16;return x;}
void main(){vec2 u=gl_FragCoord.xy/r;vec3 c=texture(s,vec2(u.x,1.-u.y)).rgb;
vec2 q=(u-vec2(.5+.1*sin(float(k)*.05),.25))*vec2(r.x/r.y,1.);
float bars=step(.5,fract(q.x*40.))*step(abs(q.x),.3)*step(abs(q.y),.04);
c=mix(c,vec3(1.,.1,.2),bars);
uint n=h(uint(gl_FragCoord.x)^h(uint(gl_FragCoord.y)^h(uint(k))));
c+=g*(float(n>>8)/16777216.-.5);o=vec4(c,1.);}`);
    gl.useProgram(p);
    const texture = () => {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      for (const [a, b] of [
        [gl.TEXTURE_MIN_FILTER, gl.LINEAR],
        [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
        [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
        [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
      ])
        gl.texParameteri(gl.TEXTURE_2D, a, b);
      return t;
    };
    const textures = window.stills.map((b) => {
      const t = texture();
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, b);
      return t;
    });
    gl.uniform2f(gl.getUniformLocation(p, "r"), width, height);
    gl.uniform1f(gl.getUniformLocation(p, "g"), grain);
    const uk = gl.getUniformLocation(p, "k");
    const draw = (k) => {
      gl.useProgram(p);
      gl.bindTexture(gl.TEXTURE_2D, textures[k % textures.length]);
      gl.uniform1i(uk, k);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };
    const read = () => {
      const px = new Uint8Array(width * height * 4);
      gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, px);
      return px;
    };
    const chunks = [];
    let decoderConfig, failure;
    const encoder = new VideoEncoder({
      output: (c, m) => {
        chunks.push(c);
        decoderConfig ??= m.decoderConfig;
      },
      error: (e) => (failure = String(e)),
    });
    encoder.configure(config);
    const t0 = performance.now();
    for (let k = 0; k < frames && !failure; k++) {
      draw(k);
      const f = new VideoFrame(canvas, { timestamp: Math.round((k * 1e6) / 60) });
      encoder.encode(f, {
        keyFrame: k % key === 0,
        ...(qpField ? { [qpField]: { quantizer: qp } } : {}),
      });
      f.close();
      while (encoder.encodeQueueSize >= 4 && !failure)
        await new Promise((r) => {
          encoder.addEventListener("dequeue", r, { once: true });
          setTimeout(r, 100);
        });
    }
    if (!failure) await encoder.flush().catch((e) => (failure = String(e)));
    if (failure) return { failure };
    const encodeMs = performance.now() - t0;
    const bytes = chunks.reduce((n, c) => n + c.byteLength, 0);
    const keys = chunks.filter((c) => c.type === "key").length;
    encoder.close();
    // Decode speed alone.
    let count = 0;
    const speed = new VideoDecoder({
      output: (f) => {
        count++;
        f.close();
      },
      error: (e) => (failure = String(e)),
    });
    speed.configure(decoderConfig);
    const t1 = performance.now();
    for (const c of chunks) speed.decode(c);
    await speed.flush().catch((e) => (failure = String(e)));
    if (failure) return { failure: `decode: ${failure}`, bytes };
    const decodeMs = performance.now() - t1;
    speed.close();
    // Differences on a few frames, through the upload the preview uses (a video frame to a texture).
    const copy = program(
      "#version 300 es\nprecision highp float;uniform sampler2D s;uniform vec2 r;out vec4 o;void main(){vec2 u=gl_FragCoord.xy/r;o=vec4(texture(s,vec2(u.x,1.-u.y)).rgb,1.);}",
    );
    gl.useProgram(copy);
    gl.uniform2f(gl.getUniformLocation(copy, "r"), width, height);
    const check = new Set([1, Math.floor(frames / 2), frames - 1]);
    const diffs = [];
    const held = texture();
    let k = 0,
      info;
    const decoder = new VideoDecoder({
      output: (f) => {
        info ??= `${f.format} ${f.colorSpace.matrix}/${f.colorSpace.primaries}/${f.colorSpace.transfer} ${f.colorSpace.fullRange ? "full" : "limited"}`;
        if (check.has(k)) {
          gl.useProgram(copy);
          gl.bindTexture(gl.TEXTURE_2D, held);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, f);
          gl.drawArrays(gl.TRIANGLES, 0, 3);
          const got = read();
          draw(k);
          const want = read();
          const hist = new Uint32Array(256);
          let sq = 0,
            luma = 0;
          for (let i = 0; i < got.length; i += 4) {
            const a = got[i] - want[i],
              b = got[i + 1] - want[i + 1],
              c = got[i + 2] - want[i + 2];
            sq += a * a + b * b + c * c;
            const y = 0.2126 * a + 0.7152 * b + 0.0722 * c;
            luma += y * y;
            hist[Math.abs(a)]++;
            hist[Math.abs(b)]++;
            hist[Math.abs(c)]++;
          }
          const n = width * height * 3;
          const at = (q) => {
            let sum = 0;
            for (let i = 0; i < 256; i++) {
              sum += hist[i];
              if (sum >= q * n) return i;
            }
            return 255;
          };
          let mean = 0;
          hist.forEach((c, i) => (mean += (c * i) / n));
          diffs.push({
            psnr: 10 * Math.log10((255 * 255 * n) / Math.max(sq, 1)),
            psnrY: 10 * Math.log10((255 * 255 * width * height) / Math.max(luma, 1)),
            mean,
            p99: at(0.99),
            p999: at(0.999),
            max: at(1),
          });
        }
        k++;
        f.close();
      },
      error: (e) => (failure = String(e)),
    });
    decoder.configure(decoderConfig);
    for (const c of chunks) {
      decoder.decode(c);
      while (decoder.decodeQueueSize > 4) await new Promise((r) => setTimeout(r, 2));
    }
    await decoder.flush();
    decoder.close();
    gl.getExtension("WEBGL_lose_context").loseContext();
    const avg = (f) => diffs.reduce((s, d) => s + d[f], 0) / diffs.length;
    const most = (f) => Math.max(...diffs.map((d) => d[f]));
    return {
      info,
      keys,
      count,
      mbps: (bytes * 8 * 60) / frames / 1e6,
      encodeFps: (frames * 1000) / encodeMs,
      decodeFps: (frames * 1000) / decodeMs,
      psnr: avg("psnr"),
      psnrY: avg("psnrY"),
      mean: avg("mean"),
      p99: most("p99"),
      p999: most("p999"),
      max: most("max"),
    };
  }, options);

const codecs = [];
const add = (name, codec4k, codecHd, extra) =>
  codecs.push({ name, codec: { 2160: codec4k, 1080: codecHd }, ...extra });
for (const accel of ["prefer-hardware", "prefer-software"]) {
  const a = accel.slice(7, 9);
  for (const [key, gop] of [
    [1, "intra"],
    [15, "gop15"],
  ]) {
    for (const bpp of key === 1 ? [0.3, 0.8, 1.6] : [0.3, 0.8])
      add(`h264 ${a} ${gop} ${bpp}bpp`, "avc1.640034", "avc1.64002a", { accel, key, bpp });
    for (const qp of key === 1 ? [10, 18] : [18])
      add(`h264 ${a} ${gop} qp${qp}`, "avc1.640034", "avc1.64002a", {
        accel,
        key,
        qp,
        field: "avc",
      });
  }
  add(`av1 ${a} gop15 0.8bpp`, "av01.0.13M.08", "av01.0.09M.08", { accel, key: 15, bpp: 0.8 });
  add(`av1 ${a} gop15 qp40`, "av01.0.13M.08", "av01.0.09M.08", {
    accel,
    key: 15,
    qp: 40,
    field: "av1",
  });
  add(`hevc ${a} gop15 0.8bpp`, "hvc1.1.6.L153.B0", "hvc1.1.6.L123.B0", {
    accel,
    key: 15,
    bpp: 0.8,
  });
}
add("h264 4:4:4 so qp18", "avc1.F40034", "avc1.F4002A", {
  accel: "prefer-software",
  key: 1,
  qp: 18,
  field: "avc",
});
add("vp9 so gop15 0.8bpp", "vp09.00.51.08", "vp09.00.41.08", {
  accel: "prefer-software",
  key: 15,
  bpp: 0.8,
});
add("vp9 so gop15 qp0 (lossless)", "vp09.00.51.08", "vp09.00.41.08", {
  accel: "prefer-software",
  key: 15,
  qp: 0,
  field: "vp9",
});
add("vp9 4:4:4 so gop15 qp0 (lossless)", "vp09.01.51.08.03", "vp09.01.41.08.03", {
  accel: "prefer-software",
  key: 15,
  qp: 0,
  field: "vp9",
});
add("vp9 4:4:4 so gop15 qp16", "vp09.01.51.08.03", "vp09.01.41.08.03", {
  accel: "prefer-software",
  key: 15,
  qp: 16,
  field: "vp9",
});
add("av1 4:4:4 so gop15 qp40", "av01.1.13M.08.0.000", "av01.1.09M.08.0.000", {
  accel: "prefer-software",
  key: 15,
  qp: 40,
  field: "av1",
});

for (const [key, gop] of [
  [1, "intra"],
  [15, "gop15"],
])
  for (const qp of [18, 22, 26])
    add(`rate30 h264 ha ${gop} qp${qp}`, "avc1.640034", "avc1.64002a", {
      accel: "prefer-hardware",
      key,
      qp,
      field: "avc",
      rate: 30,
    });
for (const qp of [4, 10, 16])
  add(`rate30 vp9 so gop15 qp${qp}`, "vp09.00.51.08", "vp09.00.41.08", {
    accel: "prefer-software",
    key: 15,
    qp,
    field: "vp9",
    rate: 30,
  });
add("rate30 av1 ha gop15 qp40", "av01.0.13M.08", "av01.0.09M.08", {
  accel: "prefer-hardware",
  key: 15,
  qp: 40,
  field: "av1",
  rate: 30,
});

const only = arg("--only");
for (const grain of [0, 0.12])
  for (const [width, height, frames] of [
    [1920, 1080, 120],
    [3840, 2160, 60],
  ]) {
    console.log(`\n${height}p, grain ${grain}`);
    for (const c of codecs) {
      if (only && !c.name.includes(only)) continue;
      const config = {
        codec: c.codec[height],
        width,
        height,
        framerate: c.rate ?? 60,
        hardwareAcceleration: c.accel,
        latencyMode: "quality",
        ...(c.field
          ? { bitrateMode: "quantizer" }
          : { bitrate: Math.round(width * height * 60 * c.bpp), bitrateMode: "variable" }),
        ...(c.field === "avc" || c.name.startsWith("h264") ? { avc: { format: "avc" } } : {}),
      };
      const r = await Promise.race([
        result({
          width,
          height,
          frames,
          config,
          key: c.key,
          qp: c.qp,
          qpField: c.field,
          grain,
        }).catch((e) => ({ failure: e.message.split("\n")[0] })),
        new Promise((r) => setTimeout(() => r({ failure: "took over 90 s" }), 90_000)),
      ]);
      const f = (n, d = 1) => n.toFixed(d).padStart(6);
      console.log(
        c.name.padEnd(36),
        r.unsupported
          ? "not offered"
          : r.failure
            ? `failed: ${r.failure}`
            : `${f(r.mbps, 0)} Mb/s  enc ${f(r.encodeFps, 0)}  dec ${f(r.decodeFps, 0)} fps  PSNR ${f(r.psnr)} Y ${f(r.psnrY)}  mean ${f(r.mean, 2)} p99 ${r.p99} p99.9 ${r.p999} max ${r.max}  keys ${r.keys}/${r.count} ${r.info}`,
      );
    }
  }
await browser.close();
server.close();
