// Worker entry point of the library's thumbnails (S3.4). Created by `createThumbnailer()`:
// renders one item at a time over the sample picture with the real compositor and pack runtime,
// and answers with a WebP still. Effects run on the picture; transitions go from the picture into
// its dusk twin; LUTs are the layer's own LUT stage, as on a clip.

import { serveHeartbeat } from "@renderly/media";
import { flicksPerFrame, type EffectUse, type TransitionUse } from "@renderly/core";
import { effectDataKey, type EffectItemData } from "./effect-program";
import { StillRenderer } from "./golden";
import type { ReferenceLayer } from "./reference";
import { samplePicture, samplePictureTo } from "./sample-picture";
import { toTransform } from "./timeline";
import type { ThumbnailReply, ThumbnailRequest } from "./thumbnails";

interface WorkerScope {
  onmessage: ((event: MessageEvent<ThumbnailRequest>) => void) | null;
  postMessage(message: ThumbnailReply): void;
}
const scope = self as unknown as WorkerScope;
serveHeartbeat(self);

let still: StillRenderer | null = null;
let size = "";
const known = new Set<string>();
/** Items that cannot run, with the reason (their thumbnail is the picture without them). */
const failures = new Map<string, string>();
let chain: Promise<void> = Promise.resolve();

const RATE: [number, number] = [30, 1];
const FRAME = flicksPerFrame(RATE);
/** Transition thumbnails use a 30-frame window, so progress steps by thirtieths. */
const WINDOW = 30;
/** The one LUT slot thumbnails use: each LUT thumbnail replaces the last. */
const LUT_ID = "thumbnail-lut";

function renderer(width: number, height: number): StillRenderer {
  if (`${width}x${height}` !== size || !still) {
    still?.dispose();
    still = new StillRenderer(new OffscreenCanvas(width, height), width, height, {
      onEffectError: (key, message) => failures.set(key, message),
    });
    size = `${width}x${height}`;
    known.clear();
  }
  return still;
}

async function withItem(r: StillRenderer, item: EffectItemData): Promise<string> {
  const key = effectDataKey(item);
  if (!known.has(key)) {
    r.setItem(item);
    known.add(key);
  }
  await r.compositor.effectsReady();
  return key;
}

function layersFor(request: ThumbnailRequest): ReferenceLayer[] {
  const { width, height } = request;
  const picture = samplePicture(width, height);
  if (request.type === "renderLut") {
    return [
      {
        image: picture,
        lut: request.lut,
        transform: toTransform({ lut: LUT_ID, lutIntensity: request.intensity }),
      },
    ];
  }
  const { item } = request;
  if (request.type === "renderTransition") {
    const use: TransitionUse = {
      pack: item.pack,
      item: item.item.id,
      version: item.version,
      hash: item.hash,
      params: {},
      easing: "linear",
      overlap: true,
      seed: 0x5eed,
      rate: RATE,
    };
    const end = WINDOW * FRAME;
    return [
      {
        image: picture,
        transform: toTransform({}),
        transition: {
          to: { image: samplePictureTo(width, height), transform: toTransform({}) },
          pair: { layer: 0, start: 0, at: end, end, use },
          t: Math.round(Math.min(1, Math.max(0, request.progress)) * WINDOW) * FRAME,
        },
      },
    ];
  }
  const use: EffectUse = {
    id: "thumbnail".padEnd(16, "0"),
    pack: item.pack,
    item: item.item.id,
    version: item.version,
    hash: item.hash,
    params: {},
    seed: 0x5eed,
    rate: RATE,
  };
  return [
    {
      image: picture,
      transform: toTransform({ effects: [use] }),
      clipTime: Math.round(request.seconds * 30) * FRAME,
    },
  ];
}

async function render(request: ThumbnailRequest) {
  const { width, height } = request;
  const r = renderer(width, height);
  const key = request.type === "renderLut" ? null : await withItem(r, request.item);
  const pixels = r.render(layersFor(request));
  const error = key ? (failures.get(key) ?? null) : null;
  // Rows come bottom first: flip them into a canvas for the encoder.
  const canvas = new OffscreenCanvas(width, height);
  const g = canvas.getContext("2d");
  if (!g) throw new Error("No 2D canvas in this worker");
  const image = g.createImageData(width, height);
  const stride = width * 4;
  for (let y = 0; y < height; y++)
    image.data.set(pixels.subarray((height - 1 - y) * stride, (height - y) * stride), y * stride);
  g.putImageData(image, 0, 0);
  const blob = await canvas.convertToBlob({ type: "image/webp", quality: 0.9 });
  scope.postMessage({ type: "rendered", id: request.id, blob, error });
}

scope.onmessage = (event) => {
  const request = event.data;
  if (
    request.type !== "render" &&
    request.type !== "renderTransition" &&
    request.type !== "renderLut"
  )
    return;
  chain = chain
    .then(() => render(request))
    .catch((reason: unknown) =>
      scope.postMessage({
        type: "rendered",
        id: request.id,
        blob: null,
        error: reason instanceof Error ? reason.message : String(reason),
      }),
    );
};
