// Worker entry point of the effects library's thumbnails (S3.4). Created by
// `createThumbnailer()`: renders one item at a time over the sample picture with the real
// compositor and pack runtime, and answers with a WebP still.

import { flicksPerFrame, type EffectUse } from "@renderly/core";
import { effectDataKey, type EffectItemData } from "./effect-program";
import { StillRenderer } from "./golden";
import { samplePicture } from "./sample-picture";
import { toTransform } from "./timeline";
import type { ThumbnailReply, ThumbnailRequest } from "./thumbnails";

interface WorkerScope {
  onmessage: ((event: MessageEvent<ThumbnailRequest>) => void) | null;
  postMessage(message: ThumbnailReply): void;
}
const scope = self as unknown as WorkerScope;

let still: StillRenderer | null = null;
let size = "";
const known = new Set<string>();
/** Items that cannot run, with the reason (their thumbnail is the picture without them). */
const failures = new Map<string, string>();
let chain: Promise<void> = Promise.resolve();

async function render(request: Extract<ThumbnailRequest, { type: "render" }>) {
  const { width, height, item } = request;
  if (`${width}x${height}` !== size || !still) {
    still?.dispose();
    still = new StillRenderer(new OffscreenCanvas(width, height), width, height, {
      onEffectError: (key, message) => failures.set(key, message),
    });
    size = `${width}x${height}`;
    known.clear();
  }
  const key = effectDataKey(item);
  if (!known.has(key)) {
    still.setItem(item);
    known.add(key);
  }
  await still.compositor.effectsReady();
  const rate: [number, number] = [30, 1];
  const use: EffectUse = {
    id: "thumbnail".padEnd(16, "0"),
    pack: item.pack,
    item: item.item.id,
    version: item.version,
    hash: item.hash,
    params: {},
    seed: 0x5eed,
    rate,
  };
  const picture = samplePicture(width, height);
  const pixels = still.render([
    {
      image: picture,
      transform: toTransform({ effects: [use] }),
      clipTime: Math.round(request.seconds * 30) * flicksPerFrame(rate),
    },
  ]);
  const error = failures.get(key) ?? null;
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
  if (request.type !== "render") return;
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
