// Colour glyphs (emoji) drawn by the browser. HarfBuzz in WASM shapes colour fonts but has no
// rasteriser for their paint graphs (COLRv1 gradients, composites), so the cluster's text is
// drawn with the same font, registered as a FontFace, on an OffscreenCanvas. Works in workers.
// The trade-off (recorded in docs/decisions/0012-text-engine.md): the picture comes from the
// browser's rasteriser, so it can differ between browsers, but it is the same in preview and
// export, which run in the same browser.

import type { ColourPicture, ColourRasteriser } from "../atlas";
import type { LoadedFont } from "../font";

type Fonts = FontFaceSet & { add(face: FontFace): void };

export interface CanvasColourRasteriser {
  rasterise: ColourRasteriser;
  /** Registers colour fonts with the browser; call before drawing glyphs from them. */
  prepare(fonts: readonly LoadedFont[]): Promise<void>;
}

/**
 * Family names are numbered across every rasteriser in this realm: several rasterisers (the
 * preview's compositors, a golden page's GPU and reference) share one FontFaceSet, and two faces
 * under one name would let one draw with the other's font.
 */
let registered = 0;

export function canvasColourRasteriser(): CanvasColourRasteriser {
  const families = new Map<LoadedFont, string>();
  const scope = globalThis as unknown as { fonts?: Fonts; document?: { fonts: Fonts } };
  const set = scope.document?.fonts ?? scope.fonts;
  let canvas: OffscreenCanvas | null = null;

  return {
    async prepare(fonts) {
      for (const font of fonts) {
        if (!font.colour || families.has(font) || !set) continue;
        const family = `renderly-colour-${registered++}`;
        const face = new FontFace(family, font.bytes.slice().buffer as ArrayBuffer);
        await face.load();
        set.add(face);
        families.set(font, family);
      }
    },
    rasterise(font, glyph, cluster, size): ColourPicture | null {
      const family = families.get(font);
      if (!family) return null;
      const box = font.box(glyph);
      const scale = size / font.upem;
      const pad = 2;
      // The canvas covers the glyph's ink box (or a generous em square without one).
      const left = box ? Math.floor(box.x0 * scale) - pad : -pad;
      const top = box ? Math.ceil(box.y1 * scale) + pad : Math.ceil(size * 1.2);
      const right = box ? Math.ceil(box.x1 * scale) + pad : Math.ceil(size * 1.5);
      const bottom = box ? Math.floor(box.y0 * scale) - pad : -Math.ceil(size * 0.4);
      const width = right - left;
      const height = top - bottom;
      if (width <= 0 || height <= 0) return null;
      canvas ??= new OffscreenCanvas(width, height);
      if (canvas.width < width || canvas.height < height) {
        canvas.width = Math.max(canvas.width, width);
        canvas.height = Math.max(canvas.height, height);
      }
      const ctx = canvas.getContext("2d", {
        willReadFrequently: true,
      }) as OffscreenCanvasRenderingContext2D;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.font = `${size}px "${family}"`;
      ctx.textBaseline = "alphabetic";
      ctx.textAlign = "left";
      ctx.direction = "ltr";
      ctx.fillStyle = "#000";
      ctx.fillText(cluster, -left, top);
      const image = ctx.getImageData(0, 0, width, height);
      const rgba = new Uint8Array(width * height * 4);
      const src = image.data;
      for (let i = 0; i < width * height; i++) {
        const a = src[i * 4 + 3] as number;
        rgba[i * 4] = Math.round(((src[i * 4] as number) * a) / 255);
        rgba[i * 4 + 1] = Math.round(((src[i * 4 + 1] as number) * a) / 255);
        rgba[i * 4 + 2] = Math.round(((src[i * 4 + 2] as number) * a) / 255);
        rgba[i * 4 + 3] = a;
      }
      return { width, height, left, top, rgba };
    },
  };
}
