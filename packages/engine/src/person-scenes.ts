// A drawn person whose true matte is known (S11.1, S11.2): what the cut-out and `u_personMask`
// make of a small, soft mask can be measured against it. Used by the golden-frame run; no CPU
// reference of the filter is kept (decision 0059).

import type { CutoutValues } from "@renderly/core";
import type { EffectItemData } from "./effect-program";
import { StillRenderer } from "./golden";
import type { InputMask } from "./input-client";
import { layerPosition, type Image, type ReferenceLayer } from "./reference";
import { toTransform } from "./timeline";

const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** How much of the pixel at (x, y), in shares of the picture's height from its centre, is person. */
function truth(x: number, y: number, pixel: number): number {
  const head = Math.hypot(x, (y + 0.18) * 0.85) - 0.13;
  const body = Math.hypot(x * 0.62, (y - 0.42) * 0.8) - 0.3;
  return 1 - smooth(-pixel, pixel, Math.min(head, body));
}

interface Scene {
  image: Image;
  alpha: Float32Array;
  mask: InputMask;
}

const BACK = (x: number, y: number) => {
  const n = 0.08 * Math.sin(x * 23) * Math.cos(y * 19) + 0.05 * Math.sin((x + y) * 61);
  return [0.16 + n, 0.36 + n, 0.5 + n] as const;
};
const PERSON = (x: number, y: number) => {
  const n = 0.06 * Math.sin(x * 37 + y * 11);
  return [0.82 + n, 0.58 + n, 0.42 + n] as const;
};

function scene(width: number, height: number): Scene {
  const data = new Float32Array(width * height * 4);
  const alpha = new Float32Array(width * height);
  for (let py = 0; py < height; py++)
    for (let px = 0; px < width; px++) {
      const x = (px + 0.5 - width / 2) / height;
      const y = (py + 0.5 - height / 2) / height;
      const a = truth(x, y, 0.75 / height);
      const [b, p] = [BACK(x, y), PERSON(x, y)];
      const o = py * width + px;
      alpha[o] = a;
      for (let c = 0; c < 3; c++) data[o * 4 + c] = (b[c] ?? 0) * (1 - a) + (p[c] ?? 0) * a;
      data[o * 4 + 3] = 1;
    }
  // As a model gives it: a fifth of the size, its edge several picture pixels wide and a little off.
  const w = Math.round(width / 5);
  const h = Math.round(height / 5);
  const mask = new Uint8Array(w * h);
  for (let my = 0; my < h; my++)
    for (let mx = 0; mx < w; mx++) {
      const x = ((mx + 0.5) / w - 0.5) * (width / height) + 0.004;
      const y = (my + 0.5) / h - 0.5;
      mask[my * w + mx] = Math.round(255 * truth(x, y, 0.016));
    }
  return {
    image: { width, height, data },
    alpha,
    mask: { id: "drawn", width: w, height: h, data: mask },
  };
}

/**
 * A drawn figure standing in `image`, and its mask: what the previews and checks of effects that
 * read `u_personMask` are shown on, since the preview footage shows no people (AGENTS.md).
 * `sway` moves it sideways, in frame heights.
 */
export function standIn(image: Image, sway = 0): { image: Image; mask: InputMask } {
  const { width, height } = image;
  const data = new Float32Array(image.data);
  const mask = new Uint8Array(width * height);
  const COAT = [0.74, 0.27, 0.2] as const;
  const SKIN = [0.84, 0.62, 0.49] as const;
  const HAIR = [0.2, 0.13, 0.1] as const;
  const pixel = 1.5 / height;
  /** Distance to a box of half size (w, h) with corners of radius r. */
  const box = (x: number, y: number, w: number, h: number, r: number) => {
    const dx = Math.abs(x) - w + r;
    const dy = Math.abs(y) - h + r;
    return Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - r;
  };
  for (let py = 0; py < height; py++)
    for (let px = 0; px < width; px++) {
      const x = (px + 0.5 - width / 2) / height - sway;
      const y = (py + 0.5 - height / 2) / height;
      const o = py * width + px;
      const head = box(x, y + 0.2, 0.078, 0.102, 0.077);
      const hair = box(x, y + 0.235, 0.088, 0.085, 0.082);
      const neck = box(x, y + 0.08, 0.036, 0.07, 0.01);
      const body = box(x, y - 0.4, 0.2 + 0.05 * smooth(-0.05, 0.4, y), 0.44, 0.13);
      const a = 1 - smooth(-pixel, pixel, Math.min(head, hair, neck, body));
      if (a === 0) continue;
      mask[o] = Math.round(255 * a);
      // Lit from one side, so the figure reads as a body and not as a cut-out of paper.
      const light = 1 - 0.45 * smooth(-0.12, 0.2, x);
      const face = Math.min(head, neck) < 0 && y > -0.235 + 0.25 * x;
      const colour = body < 0 ? COAT : face ? SKIN : HAIR;
      for (let c = 0; c < 3; c++)
        data[o * 4 + c] = (data[o * 4 + c] ?? 0) * (1 - a) + (colour[c] ?? 0) * light * a;
    }
  return {
    image: { width, height, data },
    mask: { id: `stand-in ${sway}`, width, height, data: mask },
  };
}

/** A pack effect that shows the mask it is given (red) beside the clip's own alpha (green). */
const SHOWS_MASK: EffectItemData = {
  pack: "test.people",
  version: "1.0.0",
  hash: "",
  item: {
    id: "mask",
    name: "Mask",
    slot: "stylize",
    category: "stylize",
    params: [],
    inputs: ["personMask"],
    targets: [],
    passes: [{ shader: "mask.frag", inputs: ["source", "personMask"], target: "out" }],
  } as unknown as EffectItemData["item"],
  passFiles: ["mask.frag"],
  shaders: {
    "mask.frag":
      "void main() { o_color = vec4(texture(u_personMask, v_uv).r, texture(u_source, v_uv).a, 0.0, 1.0); }",
  },
};

export interface PersonTest {
  /** Mean error in 8-bit steps over the pixels within a few of the true edge: the mask as it
   * comes, drawn larger, and the refined matte. */
  maskError: number;
  matteError: number;
  /** Largest error away from the edge: the person whole, the background gone. */
  flatError: number;
  /** Largest difference from the plain picture where the person is whole, for each background. */
  keeps: { none: number; color: number; blur: number };
  /** Largest difference from the chosen colour where the background is. */
  colorError: number;
  /** The background's detail (mean step between neighbours) as shot and out of focus. */
  detail: { sharp: number; blurred: number };
  /** Share of pixels just outside the edge that have the outline's colour. */
  outline: number;
  /** Person pixels gained by edge +1 and lost by edge -1, in shares of the person. */
  grown: number;
  shrunk: number;
  /** `u_personMask` on a turned, scaled clip against the true matte there: mean, in steps. */
  effectError: number;
  effectOutside: number;
  /** Without a mask: the cut-out and the effect change nothing. */
  unchanged: boolean;
  /** The frame after other frames equals the frame on its own. */
  deterministic: boolean;
}

const NONE: CutoutValues = {
  background: "none",
  color: "#00ff00",
  blur: 0.5,
  edge: 0,
  outlineWidth: 0,
  outlineColor: "#ffffff",
};

export function personTest(canvas: OffscreenCanvas, width = 640, height = 360): PersonTest {
  const { image, alpha, mask } = scene(width, height);
  const still = new StillRenderer(canvas, width, height, { effects: [SHOWS_MASK] });
  still.compositor.setBackground({ kind: "color", color: "#000000", blur: 0 });
  const render = (fields: Partial<CutoutValues> | null, masked = true, more = {}, shown = mask) => {
    still.compositor.setPersons(
      masked ? new Map([[0, { mask: shown, crop: [1, 1] as const }]]) : new Map(),
    );
    const transform = toTransform({
      ...(fields ? { cutout: { ...NONE, ...fields } } : {}),
      ...more,
    });
    const layer: ReferenceLayer = { image, transform, seed: 0, clipTime: 0 };
    return still.render([layer]).slice();
  };
  // Pictures are read rows bottom first; the scene's rows are top first.
  const at = (pixels: Uint8Array, x: number, y: number, c: number) =>
    pixels[((height - 1 - y) * width + x) * 4 + c] ?? 0;
  const near = (x: number, y: number, r: number) => {
    let low = 1;
    let high = 0;
    for (let dy = -r; dy <= r; dy += r / 2)
      for (let dx = -r; dx <= r; dx += r / 2) {
        const a =
          alpha[
            Math.min(height - 1, Math.max(0, y + dy)) * width +
              Math.min(width - 1, Math.max(0, x + dx))
          ] ?? 0;
        low = Math.min(low, a);
        high = Math.max(high, a);
      }
    return low === high ? (low === 1 ? "person" : "background") : "edge";
  };
  const each = (visit: (x: number, y: number) => void) => {
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) visit(x, y);
  };
  const use = {
    id: "e1",
    pack: SHOWS_MASK.pack,
    item: SHOWS_MASK.item.id,
    version: SHOWS_MASK.version,
    hash: "",
    params: {},
    seed: 1,
    rate: [30, 1] as [number, number],
  };
  const effect = { effects: [use] };
  try {
    const plain = render(null, false);
    // The matte itself, through the effect, in place.
    const matte = render(null, true, effect);
    let [maskSum, matteSum, edges, flatError] = [0, 0, 0, 0];
    each((x, y) => {
      const a = 255 * (alpha[y * width + x] ?? 0);
      const got = at(matte, x, y, 0);
      if (near(x, y, 8) !== "edge") {
        flatError = Math.max(flatError, Math.abs(got - a));
        return;
      }
      const mx = Math.min(mask.width - 1, Math.floor((x / width) * mask.width));
      const my = Math.min(mask.height - 1, Math.floor((y / height) * mask.height));
      maskSum += Math.abs((mask.data[my * mask.width + mx] ?? 0) - a);
      matteSum += Math.abs(got - a);
      edges++;
    });
    const none = render({});
    const color = render({ background: "color" });
    const blur = render({ background: "blur", blur: 1 });
    const keeps = { none: 0, color: 0, blur: 0 };
    let colorError = 0;
    const detail = { sharp: 0, blurred: 0 };
    let far = 0;
    each((x, y) => {
      const where = near(x, y, 12);
      if (where === "edge") return;
      for (let c = 0; c < 3; c++) {
        if (where === "person") {
          for (const [name, pixels] of Object.entries({ none, color, blur }))
            keeps[name as keyof typeof keeps] = Math.max(
              keeps[name as keyof typeof keeps],
              Math.abs(at(pixels, x, y, c) - at(plain, x, y, c)),
            );
          continue;
        }
        colorError = Math.max(colorError, Math.abs(at(color, x, y, c) - (c === 1 ? 255 : 0)));
        if (x === 0) continue;
        detail.sharp += Math.abs(at(plain, x, y, c) - at(plain, x - 1, y, c));
        detail.blurred += Math.abs(at(blur, x, y, c) - at(blur, x - 1, y, c));
        far++;
      }
    });
    detail.sharp /= far;
    detail.blurred /= far;
    // An outline 2% of the height wide, blue: looked at 3 pixels outside the true edge.
    const outlined = render({ background: "color", outlineWidth: 0.02, outlineColor: "#0000ff" });
    let [ring, blue] = [0, 0];
    each((x, y) => {
      if (near(x, y, 2) !== "background" || near(x, y, 4) !== "edge") return;
      ring++;
      if (at(outlined, x, y, 2) > 200 && at(outlined, x, y, 1) < 80) blue++;
    });
    const cover = (pixels: Uint8Array) => {
      let sum = 0;
      each((x, y) => (sum += 1 - at(pixels, x, y, 1) / 255));
      return sum;
    };
    // On green, what is not green is person (its own green is under 0.7: close enough to compare).
    const base = cover(color);
    const grown = cover(render({ background: "color", edge: 1 })) / base - 1;
    const shrunk = 1 - cover(render({ background: "color", edge: -1 })) / base;
    // The mask follows the clip's placement; outside the clip it is black.
    const placed = { ...effect, x: 0.1, y: -0.05, scaleX: 0.7, scaleY: 0.7, rotation: 20 };
    const turned = render(null, true, placed);
    const transform = toTransform(placed);
    let [effectSum, inside, effectOutside] = [0, 0, 0];
    each((x, y) => {
      const [u, v] = layerPosition(transform, width, height, x, y);
      const got = at(turned, x, y, 0);
      if (u < -0.01 || u > 1.01 || v < -0.01 || v > 1.01) {
        effectOutside = Math.max(effectOutside, got);
        return;
      }
      if (u < 0.01 || u > 0.99 || v < 0.01 || v > 0.99) return;
      const a = truth((u - 0.5) * (width / height), v - 0.5, 0.75 / height / 0.7);
      effectSum += Math.abs(got - 255 * a);
      inside++;
    });
    const same = (a: Uint8Array, b: Uint8Array) => a.every((value, i) => value === b[i]);
    const unchanged =
      same(render({ background: "color", outlineWidth: 0.02 }, false), plain) &&
      same(render(null, false, effect), plain);
    const cold = new StillRenderer(new OffscreenCanvas(width, height), width, height);
    cold.compositor.setBackground({ kind: "color", color: "#000000", blur: 0 });
    cold.compositor.setPersons(new Map([[0, { mask, crop: [1, 1] }]]));
    const alone = cold
      .render([
        { image, transform: toTransform({ cutout: { ...NONE, background: "blur", blur: 1 } }) },
      ])
      .slice();
    cold.dispose();
    return {
      maskError: maskSum / edges,
      matteError: matteSum / edges,
      flatError,
      keeps,
      colorError,
      detail,
      outline: blue / ring,
      grown,
      shrunk,
      effectError: effectSum / inside,
      effectOutside,
      unchanged,
      deterministic: same(alone, blur) && same(render({}), none),
    };
  } finally {
    still.dispose();
  }
}
