// Drawing the scopes (S6.4) on canvases: the GPU sends the strength of each point of the
// waveform, parade and vectorscope (and the histogram's counts); these functions colour them and
// put them in a plot area with their scale. Colours come from the design tokens (the scope tokens are the same in both themes: scopes
// are dark so that faint traces read).

import {
  LEVELS,
  SKIN_TONE_ANGLE,
  VECTOR_TARGETS,
  chroma,
  colourScope,
  type ScopeColours,
  type ScopeFrame,
  type ScopeImage,
  type ScopeKind,
} from "@renderly/engine";
import { colors } from "@renderly/ui/tokens";

const c = colors.dark;

/** The plot area inside a canvas of `width` × `height` device pixels, leaving room for labels. */
export function plotArea(
  kind: ScopeKind,
  width: number,
  height: number,
  dpr: number,
): { x: number; y: number; w: number; h: number } {
  const pad = Math.round(6 * dpr);
  if (kind === "vectorscope") {
    // Room outside the circle for the targets' names.
    const side = Math.max(1, Math.min(width, height) - pad * 2 - Math.round(28 * dpr));
    return {
      x: Math.round((width - side) / 2),
      y: Math.round((height - side) / 2),
      w: side,
      h: side,
    };
  }
  const left = Math.round(26 * dpr);
  return {
    x: left,
    y: pad,
    w: Math.max(1, width - left - pad),
    h: Math.max(1, height - pad * 2),
  };
}

/** A picture from the GPU, coloured onto a canvas of its own size so it can be drawn scaled. */
export class Picture {
  private canvas: OffscreenCanvas | null = null;
  private pixels: ImageData | null = null;

  set(
    kind: Exclude<ScopeKind, "histogram">,
    image: ScopeImage,
    colours: ScopeColours,
  ): OffscreenCanvas | null {
    if (!this.canvas || this.canvas.width !== image.width || this.canvas.height !== image.height) {
      this.canvas = new OffscreenCanvas(image.width, image.height);
      this.pixels = new ImageData(image.width, image.height);
    }
    const ctx = this.canvas.getContext("2d");
    if (!ctx || !this.pixels) return null;
    colourScope(kind, image, colours, this.pixels.data);
    ctx.putImageData(this.pixels, 0, 0);
    return this.canvas;
  }
}

function font(ctx: CanvasRenderingContext2D, dpr: number) {
  ctx.font = `${Math.round(10 * dpr)}px "Geist Mono", ui-monospace, monospace`;
}

/** Horizontal lines at 0, 25, 50, 75 and 100% with their numbers, for waveform and parade. */
function levelScale(ctx: CanvasRenderingContext2D, area: ReturnType<typeof plotArea>, dpr: number) {
  font(ctx, dpr);
  ctx.textAlign = "right";
  ctx.textBaseline = "middle";
  for (const percent of [0, 25, 50, 75, 100]) {
    const y = Math.round(area.y + area.h * (1 - percent / 100)) + 0.5;
    ctx.strokeStyle = percent === 0 || percent === 100 ? c.scopeLabel : c.scopeGraticule;
    ctx.globalAlpha = percent === 0 || percent === 100 ? 0.6 : 1;
    ctx.lineWidth = Math.max(1, Math.round(dpr / 1.5));
    ctx.beginPath();
    ctx.moveTo(area.x, y);
    ctx.lineTo(area.x + area.w, y);
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.fillStyle = c.scopeLabel;
    ctx.fillText(String(percent), area.x - 4 * dpr, y);
  }
}

export function drawScope(
  ctx: CanvasRenderingContext2D,
  kind: ScopeKind,
  frame: ScopeFrame | null,
  picture: OffscreenCanvas | null,
  width: number,
  height: number,
  dpr: number,
): void {
  ctx.globalCompositeOperation = "source-over";
  ctx.globalAlpha = 1;
  ctx.fillStyle = c.scopeBg;
  ctx.fillRect(0, 0, width, height);
  const area = plotArea(kind, width, height, dpr);
  if (kind === "histogram") return histogram(ctx, frame?.histogram ?? null, area, dpr);
  if (kind === "vectorscope") return vectorscope(ctx, picture, area, dpr);
  // Waveform and parade: levels up, the picture's columns across.
  if (picture) {
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(picture, area.x, area.y, area.w, area.h);
  }
  levelScale(ctx, area, dpr);
  if (kind === "parade") {
    font(ctx, dpr);
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    const names: [string, string][] = [
      ["R", c.scopeRed],
      ["G", c.scopeGreen],
      ["B", c.scopeBlue],
    ];
    names.forEach(([name, colour], i) => {
      const x = Math.round(area.x + (area.w * i) / 3);
      if (i > 0) {
        ctx.strokeStyle = c.scopeLabel;
        ctx.lineWidth = Math.max(1, Math.round(dpr));
        ctx.beginPath();
        ctx.moveTo(x + 0.5, area.y);
        ctx.lineTo(x + 0.5, area.y + area.h);
        ctx.stroke();
      }
      ctx.fillStyle = colour;
      ctx.fillText(name, x + 4 * dpr, area.y + 3 * dpr);
    });
  }
}

/**
 * R, G and B as filled areas added together (white where all three overlap) and luma as a line,
 * scaled to the tallest bin away from the two ends (clipped pictures pile up there).
 */
function histogram(
  ctx: CanvasRenderingContext2D,
  counts: Float32Array | null,
  area: ReturnType<typeof plotArea>,
  dpr: number,
): void {
  // Columns at 0, 25, 50, 75 and 100% of the level range.
  font(ctx, dpr);
  ctx.textAlign = "center";
  ctx.textBaseline = "bottom";
  ctx.lineWidth = Math.max(1, Math.round(dpr / 1.5));
  for (const percent of [0, 25, 50, 75, 100]) {
    const x = Math.round(area.x + (area.w * percent) / 100) + 0.5;
    ctx.strokeStyle = c.scopeGraticule;
    ctx.beginPath();
    ctx.moveTo(x, area.y);
    ctx.lineTo(x, area.y + area.h);
    ctx.stroke();
  }
  ctx.fillStyle = c.scopeLabel;
  ctx.textAlign = "right";
  ctx.textBaseline = "top";
  ctx.fillText("0", area.x - 4 * dpr, area.y + area.h - 10 * dpr);
  if (!counts) return;
  let peak = 0;
  for (let l = 1; l < LEVELS - 1; l++)
    for (let ch = 0; ch < 4; ch++) peak = Math.max(peak, counts[l * 4 + ch] ?? 0);
  if (peak === 0) for (let i = 0; i < counts.length; i++) peak = Math.max(peak, counts[i] ?? 0);
  if (peak === 0) return;
  const path = (channel: number) => {
    const p = new Path2D();
    p.moveTo(area.x, area.y + area.h);
    for (let l = 0; l < LEVELS; l++) {
      const x = area.x + ((l + 0.5) / LEVELS) * area.w;
      const v = Math.min(1, (counts[l * 4 + channel] ?? 0) / peak);
      p.lineTo(x, area.y + area.h - v * area.h);
    }
    p.lineTo(area.x + area.w, area.y + area.h);
    p.closePath();
    return p;
  };
  ctx.globalCompositeOperation = "lighter";
  ctx.globalAlpha = 0.55;
  [c.scopeRed, c.scopeGreen, c.scopeBlue].forEach((colour, ch) => {
    ctx.fillStyle = colour;
    ctx.fill(path(ch));
  });
  ctx.globalCompositeOperation = "source-over";
  ctx.globalAlpha = 1;
  ctx.strokeStyle = c.scopeTrace;
  ctx.lineWidth = Math.max(1, Math.round(dpr));
  ctx.stroke(path(3));
}

/** Cb right, Cr up; the colour targets at 75% and 100%, the skin tone line, a centre cross. */
function vectorscope(
  ctx: CanvasRenderingContext2D,
  picture: OffscreenCanvas | null,
  area: ReturnType<typeof plotArea>,
  dpr: number,
): void {
  const cx = area.x + area.w / 2;
  const cy = area.y + area.h / 2;
  const at = (cb: number, cr: number) => [cx + cb * area.w, cy - cr * area.h] as const;
  ctx.lineWidth = Math.max(1, Math.round(dpr / 1.5));
  ctx.strokeStyle = c.scopeGraticule;
  ctx.beginPath();
  ctx.arc(cx, cy, area.w / 2, 0, Math.PI * 2);
  ctx.moveTo(area.x, cy);
  ctx.lineTo(area.x + area.w, cy);
  ctx.moveTo(cx, area.y);
  ctx.lineTo(cx, area.y + area.h);
  ctx.stroke();
  if (picture) {
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(picture, area.x, area.y, area.w, area.h);
  }
  // Skin tone line, from the centre to the edge.
  ctx.strokeStyle = c.scopeLabel;
  ctx.globalAlpha = 0.6;
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(
    cx + Math.cos(SKIN_TONE_ANGLE) * (area.w / 2),
    cy - Math.sin(SKIN_TONE_ANGLE) * (area.h / 2),
  );
  ctx.stroke();
  ctx.globalAlpha = 1;
  font(ctx, dpr);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const box = 5 * dpr;
  for (const target of VECTOR_TARGETS) {
    for (const amount of [0.75, 1]) {
      const [cb, cr] = chroma(...(target.rgb.map((v) => v * amount) as [number, number, number]));
      const [x, y] = at(cb, cr);
      ctx.strokeStyle = c.scopeLabel;
      ctx.strokeRect(Math.round(x - box) + 0.5, Math.round(y - box) + 0.5, box * 2, box * 2);
      if (amount === 1) {
        // The name outside the box, away from the centre.
        const d = Math.hypot(x - cx, y - cy) || 1;
        ctx.fillStyle = c.scopeLabel;
        ctx.fillText(target.name, x + ((x - cx) / d) * 12 * dpr, y + ((y - cy) / d) * 12 * dpr);
      }
    }
  }
}
