// Worker entry point of Pack Studio's renderer (S3.6). Created by `createStudioRenderer()`: draws
// the item in development over the sample pictures with the real compositor and pack runtime,
// keeps the last version that compiled, and runs the determinism and endpoint checks.

import {
  flicksPerFrame,
  type EffectParamValue,
  type EffectUse,
  type TransitionUse,
} from "@renderly/core";
import { effectDataKey, type EffectItemData } from "./effect-program";
import { StillRenderer } from "./golden";
import type { Image, ReferenceLayer } from "./reference";
import { samplePicture, samplePictureTo } from "./sample-picture";
import {
  DETERMINISM_FRAME,
  EFFECT_LOOP,
  STUDIO_CHECK,
  STUDIO_RATE,
  STUDIO_VIEW,
  TRANSITION_FRAMES,
  TRANSITION_HOLD,
  type StudioChecks,
  type StudioReply,
  type StudioRequest,
} from "./studio";
import { toTransform } from "./timeline";
import { serveHeartbeat } from "@renderly/media";

interface WorkerScope {
  onmessage: ((event: MessageEvent<StudioRequest>) => void) | null;
  postMessage(message: StudioReply, transfer?: Transferable[]): void;
}
const scope = self as unknown as WorkerScope;
serveHeartbeat(self);

const FRAME = flicksPerFrame(STUDIO_RATE);
const SEED = 0x5eed;

interface Shown {
  item: EffectItemData;
  params: Record<string, EffectParamValue>;
}

let live: StillRenderer | null = null;
let shown: Shown | null = null;
let playing = true;
let frame = 0;
let ticks = 0;
let chain: Promise<void> = Promise.resolve();

const view = {
  from: samplePicture(STUDIO_VIEW.width, STUDIO_VIEW.height),
  to: samplePictureTo(STUDIO_VIEW.width, STUDIO_VIEW.height),
};
let check: { from: Image; to: Image } | null = null;

const isTransition = (item: EffectItemData) => item.kind === "transition";

/** The layers of frame `n` of `shown` over the pictures `from` and `to`. */
function layersAt(s: Shown, n: number, from: Image, to: Image): ReferenceLayer[] {
  const { item, params } = s;
  if (isTransition(item)) {
    const use: TransitionUse = {
      pack: item.pack,
      item: item.item.id,
      version: item.version,
      hash: item.hash,
      params,
      easing: "linear",
      overlap: true,
      seed: SEED,
      rate: STUDIO_RATE,
    };
    const end = TRANSITION_FRAMES * FRAME;
    return [
      {
        image: from,
        transform: toTransform({}),
        transition: {
          to: { image: to, transform: toTransform({}) },
          pair: { layer: 0, start: 0, at: end, end, use },
          t: Math.min(TRANSITION_FRAMES, Math.max(0, n)) * FRAME,
        },
      },
    ];
  }
  const use: EffectUse = {
    id: "studio".padEnd(16, "0"),
    pack: item.pack,
    item: item.item.id,
    version: item.version,
    hash: item.hash,
    params,
    seed: SEED,
    rate: STUDIO_RATE,
  };
  return [{ image: from, transform: toTransform({ effects: [use] }), clipTime: n * FRAME }];
}

/** The frame the sample shows at clock tick `f`: effects loop, transitions pause at each end. */
function sampleFrame(item: EffectItemData, f: number): number {
  if (!isTransition(item)) return f % EFFECT_LOOP;
  const cycle = TRANSITION_FRAMES + 2 * TRANSITION_HOLD;
  return Math.min(TRANSITION_FRAMES, Math.max(0, (f % cycle) - TRANSITION_HOLD));
}

function draw(): void {
  if (!live) return;
  if (!shown) {
    live.show([{ image: view.from, transform: toTransform({}) }]);
    return;
  }
  live.show(layersAt(shown, sampleFrame(shown.item, frame), view.from, view.to));
}

/** A compositor of its own on a canvas of its own (each check starts cold). */
function fresh(onError?: (message: string) => void): StillRenderer {
  const { width, height } = STUDIO_CHECK;
  return new StillRenderer(new OffscreenCanvas(width, height), width, height, {
    onEffectError: (_key, message) => onError?.(message),
  });
}

/** Frees the renderer and its context now rather than when it is collected (browsers cap live contexts). */
function done(r: StillRenderer): void {
  r.dispose();
}

function compare(a: Uint8Array, b: Uint8Array): { differing: number; largest: number } {
  let differing = 0;
  let largest = 0;
  for (let i = 0; i < a.length; i += 4) {
    let d = 0;
    for (let c = 0; c < 4; c++) d = Math.max(d, Math.abs((a[i + c] ?? 0) - (b[i + c] ?? 0)));
    if (d > 0) differing++;
    largest = Math.max(largest, d);
  }
  return { differing, largest };
}

/**
 * Renders frame N cold (the compile probe too): the pixels, or why the item cannot run. A
 * transition's N is a little past its middle; an effect's is DETERMINISM_FRAME.
 */
async function cold(s: Shown): Promise<{ pixels: Uint8Array } | { error: string }> {
  let error: string | null = null;
  const r = fresh((message) => (error ??= message));
  try {
    check ??= {
      from: samplePicture(STUDIO_CHECK.width, STUDIO_CHECK.height),
      to: samplePictureTo(STUDIO_CHECK.width, STUDIO_CHECK.height),
    };
    r.setItem(s.item);
    await r.compositor.effectsReady();
    const pixels = r.render(layersAt(s, checkFrame(s.item), check.from, check.to));
    return error ? { error } : { pixels };
  } finally {
    done(r);
  }
}

const checkFrame = (item: EffectItemData) =>
  isTransition(item) ? TRANSITION_FRAMES / 2 + 1 : DETERMINISM_FRAME;

/** The checks, given frame N rendered cold. */
async function checks(s: Shown, coldPixels: Uint8Array): Promise<StudioChecks> {
  const started = performance.now();
  const pictures = check as { from: Image; to: Image };
  const n = checkFrame(s.item);
  const played = fresh();
  let last: Uint8Array | null = null;
  try {
    played.setItem(s.item);
    await played.compositor.effectsReady();
    for (let k = 0; k <= n; k++) last = played.render(layersAt(s, k, pictures.from, pictures.to));
  } finally {
    done(played);
  }
  const d = compare(coldPixels, last as Uint8Array);
  const out: StudioChecks = {
    key: effectDataKey(s.item),
    determinism: { pass: d.differing === 0, frame: n, ...d },
    ms: 0,
  };
  if (isTransition(s.item)) {
    const r = fresh();
    try {
      r.setItem(s.item);
      await r.compositor.effectsReady();
      const plainFrom = r.render([{ image: pictures.from, transform: toTransform({}) }]);
      const plainTo = r.render([{ image: pictures.to, transform: toTransform({}) }]);
      const start = compare(r.render(layersAt(s, 0, pictures.from, pictures.to)), plainFrom);
      const end = compare(
        r.render(layersAt(s, TRANSITION_FRAMES, pictures.from, pictures.to)),
        plainTo,
      );
      out.endpoints = {
        pass: start.largest <= 1 && end.largest <= 1,
        start: start.largest,
        end: end.largest,
      };
    } finally {
      done(r);
    }
  }
  out.ms = Math.round(performance.now() - started);
  return out;
}

async function setItem(id: number, s: Shown): Promise<void> {
  const probe = await cold(s);
  if ("error" in probe) {
    scope.postMessage({ type: "item", id, ok: false, message: probe.error });
    return;
  }
  // It compiles: it replaces the version shown, on screen at once.
  if (shown && effectDataKey(shown.item) !== effectDataKey(s.item))
    live?.compositor.setEffectItem(effectDataKey(shown.item), null);
  shown = s;
  live?.setItem(s.item);
  if (live) await live.compositor.effectsReady();
  draw();
  scope.postMessage({ type: "item", id, ok: true });
  const result = await checks(s, probe.pixels);
  scope.postMessage({ type: "checks", id: 0, checks: result });
}

async function runChecks(id: number): Promise<void> {
  if (!shown) {
    scope.postMessage({ type: "checks", id, checks: null });
    return;
  }
  const s = shown;
  const probe = await cold(s);
  if ("error" in probe) {
    scope.postMessage({ type: "checks", id, checks: null, error: probe.error });
    return;
  }
  scope.postMessage({ type: "checks", id, checks: await checks(s, probe.pixels) });
}

function read(id: number, n: number): void {
  if (!live || !shown) {
    scope.postMessage({ type: "pixels", id, pixels: null });
    return;
  }
  const pixels = live.render(layersAt(shown, n, view.from, view.to));
  scope.postMessage({ type: "pixels", id, pixels }, [pixels.buffer]);
}

function tick(): void {
  if (!live) return;
  if (playing && shown) {
    frame++;
    draw();
  }
  // Once a second: the item's time per frame, as the runtime measured it.
  if (++ticks % STUDIO_RATE[0] === 0 && shown)
    scope.postMessage({ type: "times", effects: live.compositor.effectStatus() });
}

function queue(run: () => Promise<void> | void, onError: (message: string) => void): void {
  chain = chain
    .then(run)
    .catch((reason: unknown) => onError(reason instanceof Error ? reason.message : String(reason)));
}

scope.onmessage = (event) => {
  const request = event.data;
  switch (request.type) {
    case "init": {
      const { width, height } = STUDIO_VIEW;
      live = new StillRenderer(request.canvas, width, height);
      live.keep(view.from);
      live.keep(view.to);
      // After a GPU reset (decision record 0021) three.js makes its objects again on first use;
      // the picture on screen must be drawn again.
      request.canvas.addEventListener("webglcontextrestored", () => draw());
      draw();
      setInterval(tick, 1000 / STUDIO_RATE[0]);
      return;
    }
    case "item":
      queue(
        () => setItem(request.id, { item: request.item, params: request.params }),
        (message) => scope.postMessage({ type: "item", id: request.id, ok: false, message }),
      );
      return;
    case "params":
      queue(
        () => {
          if (!shown) return;
          shown = { ...shown, params: request.params };
          draw();
        },
        () => undefined,
      );
      return;
    case "check":
      queue(
        () => runChecks(request.id),
        (message) =>
          scope.postMessage({ type: "checks", id: request.id, checks: null, error: message }),
      );
      return;
    case "play":
      playing = request.on;
      return;
    case "read":
      queue(
        () => read(request.id, request.frame),
        () => scope.postMessage({ type: "pixels", id: request.id, pixels: null }),
      );
      return;
  }
};
