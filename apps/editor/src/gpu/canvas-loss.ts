// 2D canvases after a graphics reset (decision record 0021). When the browser's graphics process
// stops (a driver fault, the machine running out of graphics memory), every canvas the GPU drew
// loses its pixels: the browser fires `contextlost`, then `contextrestored` with the canvas blank
// (an opaque canvas shows black). Anything drawn only when it changes must draw again then, and
// pictures kept from before (waveform images, filmstrip bitmaps) may be blank too.

type LossTarget = HTMLCanvasElement | OffscreenCanvas;

/**
 * Calls `restored` each time the browser gives `canvas` back after a reset (its pixels are then
 * gone). Returns a function that stops listening.
 */
export function onCanvasRestored(canvas: LossTarget, restored: () => void): () => void {
  const listener = () => {
    notifyReset();
    restored();
  };
  canvas.addEventListener("contextrestored", listener);
  return () => canvas.removeEventListener("contextrestored", listener);
}

const resetListeners = new Set<() => void>();
let resets = 0;
let lastResetAt = -Infinity;

/** Many canvases are restored at once after one reset: listeners hear it once per 250 ms. */
function notifyReset(): void {
  const now = performance.now();
  if (now - lastResetAt < 250) return;
  lastResetAt = now;
  resets++;
  for (const listener of resetListeners) listener();
}

/** Hears every graphics reset a 2D canvas saw (pictures kept from before it are gone). */
export function onGraphicsReset(listener: () => void): () => void {
  resetListeners.add(listener);
  return () => resetListeners.delete(listener);
}

/** How many graphics resets the page's 2D canvases have seen (the checks read it). */
export const graphicsResets = () => resets;
