// Layers → one picture. Each layer keeps its own target holding its last uploaded frame, so a
// layer that updates less often (keyframe-only under decoder pressure) still shows its last
// picture. Compositing fills the composite target with the sequence's background (a colour, or
// the bottom layer's picture blurred to fill the frame), then draws the layers bottom to top,
// each with its transform, crop, opacity and blend mode.
//
// Layer targets hold premultiplied colour: the uploader writes it that way, and any input with
// straight alpha must be premultiplied on its way in. Normal layers are drawn with the GPU's
// premultiplied "over" blending. Other blend modes need the colour underneath, which a shader
// cannot read from the target it draws to, so they draw into a second composite target reading
// the first, and the two swap.
//
// Every target is reserved in the MemoryBudget first; past the ceiling a layer gets no target
// and is not drawn, and a blend mode without its second target draws as normal.
//
// Colour (S2.6): a layer's grade (its LUT and `adjust` values, grade-shader.ts) is applied as the
// layer is sampled, before its opacity and blend. An adjustment layer is a pass of its own that
// grades the composite so far into the second target, mixed in by its opacity, and the two swap.
//
// Keys and masks (S2.7, matte-shader.ts) are applied as the layer is sampled too, in the slot
// order source → chroma key → grade → mask → opacity → blend. The matte view draws one layer's
// alpha (after its key and mask, before its opacity) as grey on black, and nothing else.
//
// Cut-outs (S11.1, person-matte.ts) come first of all: a clip with one is drawn from a picture of
// its people made before the layers are drawn (`prepareCutOuts`), so its key, grade, masks and
// effects all work on that. The mask comes from outside (`setPersons`); without it the clip is
// drawn as it is. A pack effect that reads `u_personMask` (S11.2) gets the same matte placed in
// the frame as the clip is.
//
// Pack effects (S3.2, effect-runtime.ts) on a clip run in the frame, between its colour and its
// mask: source → chroma key → builtin.color (the LUT and adjust, fused into the sampling as
// before) → the clip's pack effects in slot order (filter, adjust, grade, stylize; stylize in the
// user's order) → mask → opacity → blend. The clip is first drawn as it sits in the frame (keyed
// and graded, nothing else) into a picture of the output size, the effects run over that
// picture, and the result is drawn with the clip's mask, opacity and blend mode. Effects so see
// the clip as placed, at the output's resolution, like an adjustment layer over that clip alone,
// and may spread past its edges (a glow). An adjustment layer runs its stack over everything
// below it: builtin.color first (a runtime pass of its own), then its pack effects, mixed in by
// its opacity.
//
// Transitions (S3.3): a transition draw holds its two clips. Each is drawn whole as it sits in the
// frame (keyed, graded, through its effects, masked, at its opacity) into a picture of its own,
// the transition item runs over the two (u_from, u_to), and the result is drawn over what is below
// with the clips' blend mode when they share one (normal otherwise). Drawn into a cleared picture
// and then over the composite, an opaque pixel keeps exactly the value a plain draw gives it, so a
// transition that returns u_from at progress 0 (u_to at 1) shows exactly the plain clip there.
//
// Scripted transitions (S3.9, scripted-runtime.ts) take the same place: the two clips drawn whole,
// the item (a sandboxed script's description, executed by the host) over them, the result over
// the composite. A scripted item that cannot draw (suspended, starting) is a plain cut too.

import type { BackgroundSettings, CutoutValues } from "@renderly/core";
import type { FrameInput } from "@renderly/media";
import * as THREE from "three";
import {
  BLACK_BACKGROUND,
  BLEND_GLSL,
  BLUR_TAPS,
  blendIndex,
  blurPlan,
  fillZoom,
  hexColor,
} from "./blend";
import { growRect, makeTarget, Pass, type PixelRect, unionRect, withinRect } from "./gpu";
import { GRADE_GLSL, GradeTextures, gradeUniforms, type LutData } from "./grade-shader";
import {
  BUILTIN_COLOR,
  BUILTIN_COLOR_KEY,
  bindColor,
  colorIsOn,
  colorUniforms,
} from "./builtin-color";
import {
  bySlot,
  generatorHostValues,
  hostValues,
  transitionHostValues,
  usableProgram,
  type EffectItemData,
  type EffectProgram,
} from "./effect-program";
import { PersonMattes, type MatteLayer, type PersonPicture } from "./person-matte";
import { EffectRuntime, type EffectStatus, type EffectStep } from "./effect-runtime";
import type { ScriptedRuntime, ScriptBackend } from "./scripted-runtime";
import type { ScriptedItemData } from "@renderly/packs/scripted";
import {
  applyMatrix,
  effectItemKey,
  MAX_CLIP_PLANES,
  type EffectUse,
  MAX_MOTION_SAMPLES,
  nestScale,
  outerScale,
  placedMatrices,
  placedMatrix,
  type Placement,
} from "@renderly/core";
import type { Size } from "./layout";
import { applyMatte, matteGlsl, matteUniforms, needsFullMask } from "./matte-shader";
import {
  layerClip,
  layerCoordinate,
  layerFromFrame,
  layerPlanes,
  sampleMatrices,
} from "./reference";
import { halfFloatTargetBytes, type MemoryBudget } from "./memory";
import { isMediaImageKey } from "./image-frames";
import { MediaImages } from "./media-images";
import { StickerRuntime, type StickerData } from "./sticker-runtime";
import { BackgroundImages, coverScale, type BackgroundImageData } from "./background-image";
import { textMaskDraw } from "./mask-text";
import type { GraphShape, GraphText } from "@renderly/core";
import type { TextFontData, TextItemData } from "./text-layouts";
import { shapeSceneAt } from "./shape-layout";
import type { ShapeScene } from "./shape-scene";
import { ShapeRuntime } from "./shape-runtime";
import { TextRuntime, type TextDrawStats } from "./text-runtime";
import { LruKeys } from "./scrub";
import type { CutPair, FrameGroup, Transform } from "./timeline";

/** Composited frames kept for scrubbing. */
export const FRAME_CACHE_ENTRIES = 12;

/**
 * Where an output pixel samples its layer. Each output pixel is mapped back to the layer through
 * the inverse of the layer's matrix (core `layerMatrix`, decision 0033), worked out on the CPU
 * once per draw. Pixels outside the picture's box less the crop sample nothing. The CPU
 * reference (reference.ts) samples through the same inverse.
 */
const MAPPING_UNIFORMS = /* glsl */ `
uniform sampler2D tLayer;
uniform vec2 uSize;      // composite size in pixels
uniform mat3 uLayerFromFrame; // frame pixels (from the top-left, y down) to layer pixels (from its centre)
uniform float uOpacity;
uniform vec2 uBox;       // share of the layer the picture covers, per axis (about the centre)
uniform vec4 uCrop;      // left, top, right, bottom, as a fraction of the picture
uniform int uMatte;      // 1: the layer's alpha as grey (the matte view)
uniform int uProcessed;  // 1: the clip after its effects, in the frame (tProcessed)
uniform sampler2D tProcessed;
uniform int uDrawSerial; // a new value on every draw (Compositor.passesFor); never negative
// Motion blur (decision 0039): the layer is sampled through each of uSamples placements and the
// samples averaged; a layer drawn once has one, uLayerFromFrame.
uniform int uSamples;
uniform mat3 uSampleFromFrame[${MAX_MOTION_SAMPLES}];
// Several masks and a track matte (S7.5, decision 0042): their coverage, worked out in the frame
// before the draw (COVER_MASK, COVER_MATTE), multiplies the clip before its opacity.
uniform int uCoverOn;
uniform sampler2D tCover;
// Compounds (S7.2, decision 0041): an inlined layer keeps what lies inside every enclosing
// compound's box: each plane (a, b, c) keeps a x + b y + c >= 0, in frame pixels from the top-left.
uniform int uPlanes;
uniform vec3 uPlane[${MAX_CLIP_PLANES}];
// 1: a camera's blur moves the boxes (S7.4): the planes are in layer pixels, for each sample.
uniform int uPlanePerSample;
in vec2 vUv;
out vec4 fragColor;

/** True when frame pixel \`px\` lies inside every clip plane. */
bool insidePlanes(vec2 px) {
  for (int i = 0; i < ${MAX_CLIP_PLANES}; i++) {
    if (i >= uPlanes) break;
    if (dot(uPlane[i].xy, px) + uPlane[i].z < 0.0) return false;
  }
  return true;
}

/** True when frame pixel \`px\` is inside the planes (at any sample, when each has its own). */
bool insideBoxes(vec2 px) {
  if (uPlanePerSample == 0) return insidePlanes(px);
  for (int i = 0; i < ${MAX_MOTION_SAMPLES}; i++) {
    if (i >= uSamples) break;
    vec3 h = uSampleFromFrame[i] * vec3(px, 1.0);
    if (insidePlanes(h.xy / h.z)) return true;
  }
  return false;
}

`;

/** `layerAt` with the plain mask (`matteGlsl(false)`): the program clips use by default. */
const PLAIN_LAYER = /* glsl */ `
/**
 * The layer's colour (premultiplied: keyed, graded, masked, averaged over its motion blur
 * samples, times the opacity) at this pixel; false outside it.
 */
bool layerAt(out vec4 color) {
  color = vec4(0.0);
  if (uDrawSerial < 0) return false;
  vec2 d = vec2(vUv.x, 1.0 - vUv.y);                  // frame coordinates, y down
  if (!insideBoxes(d * uSize)) return false;
  if (uProcessed == 1) {
    // Keyed, graded, blurred and through its effects already; effects may reach past the
    // picture's edges. The mask sits where the frame's own placement puts it.
    vec3 h = uLayerFromFrame * vec3(d * uSize, 1.0);  // layer pixels, from its centre
    vec2 p = h.xy / (h.z * uSize) + 0.5;              // layer, 0..1 (y down)
    vec2 picture = (p - (0.5 - 0.5 * uBox)) / uBox;
    color = texture(tProcessed, vUv);
    if (uMaskOn == 1) color *= maskAt(picture, uBox * uSize);
    if (uCoverOn == 1) color *= texture(tCover, vUv).r;
    color *= uOpacity;
    return color.a > 0.0;
  }
  vec2 lo = 0.5 - 0.5 * uBox + uCrop.xy * uBox;
  vec2 hi = 0.5 + 0.5 * uBox - uCrop.zw * uBox;
  vec4 sum = vec4(0.0);
  bool hit = false;
  for (int i = 0; i < ${MAX_MOTION_SAMPLES}; i++) {
    if (i >= uSamples) break;
    vec3 h = uSampleFromFrame[i] * vec3(d * uSize, 1.0);
    if (uPlanePerSample == 1 && !insidePlanes(h.xy / h.z)) continue;
    vec2 p = h.xy / (h.z * uSize) + 0.5;
    vec2 picture = (p - (0.5 - 0.5 * uBox)) / uBox;
    if (any(lessThan(p, lo)) || any(greaterThan(p, hi))) continue;
    hit = true;
    vec2 uv = vec2(p.x, 1.0 - p.y);
    vec4 c = sharpenedAt(tLayer, uv);
    if (uKeyOn == 1) c = keyed(tLayer, uv, c);
    if (uGradeOn == 1 && c.a > 0.0) {
      float aspect = (uBox.x * uSize.x) / (uBox.y * uSize.y);
      // Grain is seeded by the output pixel: an exact integer on every GPU (a position in the
      // layer, turned or scaled, can round onto its neighbour and get other noise).
      vec3 graded = gradeColor(c.rgb / c.a, picture, aspect, ivec2(gl_FragCoord.xy));
      c = vec4(graded * c.a, c.a);
    }
    if (uMaskOn == 1) c *= maskAt(picture, uBox * uSize);
    sum += c;
  }
  if (!hit) return false;
  // One sample divides by 1: exact, so a layer drawn once is unchanged.
  color = sum / float(uSamples);
  if (uCoverOn == 1) color *= texture(tCover, vUv).r;
  if (uMatte == 1) {
    color = vec4(vec3(color.a), 1.0);
    return true;
  }
  color *= uOpacity;
  return true;
}`;

/**
 * `layerAt` with the full mask (`matteGlsl(true)`): the stroke and shadow may fall outside the
 * picture's box, so the mask runs outside it too.
 */
const FULL_LAYER = /* glsl */ `
/**
 * The layer's colour (premultiplied: keyed, graded, masked, averaged over its motion blur
 * samples, times the opacity) at this pixel; false outside it.
 */
bool layerAt(out vec4 color) {
  color = vec4(0.0);
  if (uDrawSerial < 0) return false;
  vec2 d = vec2(vUv.x, 1.0 - vUv.y);                  // frame coordinates, y down
  if (!insideBoxes(d * uSize)) return false;
  vec2 px = uBox * uSize;
  bool processed = uProcessed == 1;
  vec2 lo = 0.5 - 0.5 * uBox + uCrop.xy * uBox;
  vec2 hi = 0.5 + 0.5 * uBox - uCrop.zw * uBox;
  // A processed picture (blurred already) is read once, its mask where the frame's own
  // placement puts it.
  int n = processed ? 1 : uSamples;
  vec4 sum = vec4(0.0);
  bool hit = false;
  for (int i = 0; i < ${MAX_MOTION_SAMPLES}; i++) {
    if (i >= n) break;
    vec3 h = (processed ? uLayerFromFrame : uSampleFromFrame[i]) * vec3(d * uSize, 1.0);
    if (!processed && uPlanePerSample == 1 && !insidePlanes(h.xy / h.z)) continue;
    vec2 p = h.xy / (h.z * uSize) + 0.5;               // layer, 0..1 (y down)
    vec2 picture = (p - (0.5 - 0.5 * uBox)) / uBox;
    bool inside = !(any(lessThan(p, lo)) || any(greaterThan(p, hi)));
    vec4 c = vec4(0.0);
    if (processed) {
      // Keyed, graded and through its effects already; effects may reach past the picture's edges.
      c = texture(tProcessed, vUv);
    } else if (inside) {
      vec2 uv = vec2(p.x, 1.0 - p.y);
      c = sharpenedAt(tLayer, uv);
      if (uKeyOn == 1) c = keyed(tLayer, uv, c);
      if (uGradeOn == 1 && c.a > 0.0) {
        float aspect = (uBox.x * uSize.x) / (uBox.y * uSize.y);
        // Grain is seeded by the output pixel: an exact integer on every GPU (a position in the
        // layer, turned or scaled, can round onto its neighbour and get other noise).
        vec3 graded = gradeColor(c.rgb / c.a, picture, aspect, ivec2(gl_FragCoord.xy));
        c = vec4(graded * c.a, c.a);
      }
    }
    // The mask's stroke and shadow may fall outside the picture's box (where the clip is not). One
    // call for both paths: the shapes are inlined at every call, and each copy adds compile time.
    if (uMaskOn == 1) c = masked(c, picture, px, uCrop, vUv);
    if (processed || inside || c.a > 0.0) hit = true;
    sum += c;
  }
  float cover = uCoverOn == 1 ? texture(tCover, vUv).r : 1.0;
  if (processed) {
    color = sum * cover * uOpacity;
    return color.a > 0.0;
  }
  if (!hit) return false;
  // One sample divides by 1: exact, so a layer drawn once is unchanged.
  color = sum / float(n) * cover;
  if (uMatte == 1) {
    color = vec4(vec3(color.a), 1.0);
    return true;
  }
  color *= uOpacity;
  return true;
}`;

/** The mapping and `layerAt`, with the plain or the full mask (see `matteGlsl`). */
const mapping = (full: boolean) =>
  `${GRADE_GLSL}\n${matteGlsl(full)}\n${MAPPING_UNIFORMS}\n${full ? FULL_LAYER : PLAIN_LAYER}`;

/** A normal layer: drawn with the GPU's premultiplied blending. */
const normalShader = (full: boolean) => /* glsl */ `
${mapping(full)}
void main() {
  vec4 color;
  if (!layerAt(color)) discard;
  fragColor = color;
}`;

const makeNormal = (full: boolean) =>
  new Pass(normalShader(full), mappingUniforms(), { premultiplied: true });
const makeBlended = (full: boolean) =>
  new Pass(blendedShader(full), {
    ...mappingUniforms(),
    tBackdrop: { value: null },
    uMode: { value: 0 },
  });

/** Any other blend mode: reads the composite so far and writes the whole result. */
const blendedShader = (full: boolean) => /* glsl */ `
uniform sampler2D tBackdrop;
uniform int uMode;
${mapping(full)}
${BLEND_GLSL}
void main() {
  vec4 b = texture(tBackdrop, vUv);
  vec4 s;
  if (!layerAt(s) || s.a <= 0.0) {
    fragColor = b;
    return;
  }
  vec3 cs = clamp(s.rgb / s.a, 0.0, 1.0);
  vec3 cb = b.a > 0.0 ? clamp(b.rgb / b.a, 0.0, 1.0) : vec3(0.0);
  vec3 mixed = blendColor(uMode, cb, cs);
  fragColor = vec4(s.rgb * (1.0 - b.a) + b.rgb * (1.0 - s.a) + s.a * b.a * mixed,
                   s.a + b.a * (1.0 - s.a));
}`;

/** The bottom picture magnified to cover the frame and shrunk into the small blur target. */
const BLUR_FILL = /* glsl */ `
uniform sampler2D tLayer;
uniform vec2 uSmall;   // small target size in pixels
uniform float uZoom;   // magnification that makes the picture cover the frame
uniform vec2 uBox;     // share of the layer the picture covers
in vec2 vUv;
out vec4 fragColor;
void main() {
  vec2 cell = floor(vUv * uSmall);
  // Samples stay a texel inside the picture, so its edge never mixes in the empty bars.
  vec2 texel = 1.0 / vec2(textureSize(tLayer, 0));
  vec2 lo = 0.5 - 0.5 * uBox + texel;
  vec2 hi = 0.5 + 0.5 * uBox - texel;
  vec4 sum = vec4(0.0);
  for (int j = 0; j < ${BLUR_TAPS}; j++)
    for (int i = 0; i < ${BLUR_TAPS}; i++) {
      vec2 d = (cell + (vec2(float(i), float(j)) + 0.5) / ${BLUR_TAPS}.0) / uSmall;
      sum += texture(tLayer, clamp(0.5 + (d - 0.5) / uZoom, lo, hi));
    }
  fragColor = vec4(sum.rgb / ${BLUR_TAPS * BLUR_TAPS}.0, 1.0);
}`;

/** One direction of a Gaussian blur, on texel centres with edges clamped. */
const BLUR = /* glsl */ `
uniform sampler2D tImage;
uniform ivec2 uStep;       // (1, 0) or (0, 1)
uniform int uRadius;
uniform float uWeights[49];
in vec2 vUv;
out vec4 fragColor;
void main() {
  ivec2 size = textureSize(tImage, 0);
  ivec2 at = ivec2(gl_FragCoord.xy);
  vec4 sum = texelFetch(tImage, at, 0) * uWeights[0];
  for (int i = 1; i <= uRadius; i++) {
    sum += texelFetch(tImage, clamp(at + uStep * i, ivec2(0), size - 1), 0) * uWeights[i];
    sum += texelFetch(tImage, clamp(at - uStep * i, ivec2(0), size - 1), 0) * uWeights[i];
  }
  fragColor = vec4(sum.rgb, 1.0);
}`;

const COPY = /* glsl */ `
uniform sampler2D tImage;
in vec2 vUv;
out vec4 fragColor;
void main() {
  fragColor = texture(tImage, vUv);
}`;

/** One sample of a layer's picture, as straight colour (the eyedropper). */
const PICK = /* glsl */ `
uniform sampler2D tImage;
uniform vec2 uAt;
out vec4 fragColor;
void main() {
  vec4 c = texture(tImage, uAt);
  fragColor = c.a > 0.0 ? vec4(clamp(c.rgb / c.a, 0.0, 1.0), c.a) : vec4(0.0);
}`;

/**
 * A picture background (version 18): the picture magnified to cover the frame (uScale: picture
 * coordinates per frame coordinate about the centre), over the background colour by its alpha.
 * The picture is straight RGBA, rows top first.
 */
const BACKGROUND_IMAGE = /* glsl */ `
uniform sampler2D tImage;
uniform vec2 uScale;
uniform vec3 uColor;
in vec2 vUv;
out vec4 fragColor;
void main() {
  vec2 d = vec2(vUv.x, 1.0 - vUv.y);
  vec4 c = texture(tImage, 0.5 + (d - 0.5) * uScale);
  fragColor = vec4(c.rgb * c.a + uColor * (1.0 - c.a), 1.0);
}`;

/** An adjustment layer: what its effects made of everything below, mixed in by its opacity. */
const MIX = /* glsl */ `
uniform sampler2D tBackdrop;
uniform sampler2D tImage;
uniform float uOpacity;
in vec2 vUv;
out vec4 fragColor;
void main() {
  fragColor = mix(texture(tBackdrop, vUv), texture(tImage, vUv), uOpacity);
}`;

/** What the compositor runs: a declarative pack item, or a scripted transition (S3.9). */
export type PackItemData = EffectItemData | ScriptedItemData;

/** Written here rather than imported, so the compositor needs nothing of the sandboxes at load. */
const isScripted = (data: PackItemData | null): data is ScriptedItemData =>
  data !== null && "scripted" in data && data.scripted === true;

export interface LayerDraw {
  layer: number;
  transform: Transform;
  /** An adjustment layer: grades what is below (its transform's opacity and grade only). */
  adjustment?: boolean;
  /** Varies the grain from frame to frame (the frame's index on the timeline). */
  seed?: number;
  /** Time since the clip started, in flicks: what its pack effects animate with. */
  clipTime?: number;
  /**
   * A text clip (S4.3): its text at clip time `time`, drawn placed in the frame (text-runtime.ts)
   * and then through the clip's effects, mask, opacity and blend as a clip with effects is.
   */
  text?: { text: GraphText; time: number };
  /**
   * A shape clip (S10.3): its tree at clip time `time`, drawn placed in the frame
   * (shape-layout.ts, shape-runtime.ts), then as a text is.
   */
  shape?: { shape: GraphShape; time: number };
  /** A sticker (S3.10): its picture at its own time is drawn into the layer's target first. */
  sticker?: { key: string; time: number };
  /** A generator (S12.1): its item makes the layer's picture at its own time, drawn first. */
  generator?: { use: EffectUse; time: number };
  /** A transition between two clips at timeline time `t` (timeline.ts `frameDraws`). */
  transition?: { from: LayerDraw; to: LayerDraw; pair: CutPair; t: number };
  /**
   * Motion blur (S5.6, decision 0039): where the clip sits at each sample of the frame. It is
   * sampled through each placement and the samples averaged; without it, drawn once.
   */
  motion?: readonly Placement[];
  /**
   * A track matte (S7.5, timeline.ts `withMattes`): the source's draw, drawn whole into a picture
   * of its own and read by its alpha or luma; the clip is multiplied by it before its opacity.
   */
  matte?: { source: LayerDraw; channel: "alpha" | "luma"; invert: boolean };
  /**
   * A compound drawn isolated (S7.2, decision 0041): its members drawn into an intermediate
   * picture of the frame, which is then drawn 1:1 with the compound's grade, effects, mask,
   * opacity and blend (`transform` is the compound's).
   */
  group?: Omit<FrameGroup, "members" | "link"> & {
    link?: FrameGroup["link"];
    members: readonly LayerDraw[];
  };
}

function mappingUniforms(): Record<string, THREE.IUniform> {
  return {
    ...gradeUniforms(),
    ...matteUniforms(),
    uMatte: { value: 0 },
    tLayer: { value: null },
    uSize: { value: new THREE.Vector2(2, 2) },
    uLayerFromFrame: { value: new THREE.Matrix3() },
    uOpacity: { value: 1 },
    uBox: { value: new THREE.Vector2(1, 1) },
    uCrop: { value: new THREE.Vector4() },
    uProcessed: { value: 0 },
    tProcessed: { value: null },
    uDrawSerial: { value: 0 },
    uSamples: { value: 1 },
    uSampleFromFrame: {
      value: Array.from({ length: MAX_MOTION_SAMPLES }, () => new THREE.Matrix3()),
    },
    uCoverOn: { value: 0 },
    tCover: { value: null },
    uPlanes: { value: 0 },
    uPlanePerSample: { value: 0 },
    uPlane: { value: Array.from({ length: MAX_CLIP_PLANES }, () => new THREE.Vector3()) },
  };
}

/**
 * One of a clip's several masks (S7.5) combined into its coverage in the frame: coverage starts
 * at 0 and each mask combines in order, add the larger, subtract `c × (1 − m)`, intersect the
 * smaller. The mask is the shape's edge only (no stroke or shadow), measured as the clip's own
 * mask is, through the frame's placement; a text mask reads its words placed in the frame.
 */
const COVER_MASK = /* glsl */ `
${matteGlsl(true)}
uniform sampler2D tPrev;
uniform int uHasPrev;
uniform int uMode;        // 0 add, 1 subtract, 2 intersect
uniform mat3 uLayerFromFrame;
uniform vec2 uSize;
uniform vec2 uBox;
in vec2 vUv;
out vec4 fragColor;
void main() {
  vec2 d = vec2(vUv.x, 1.0 - vUv.y);
  vec3 h = uLayerFromFrame * vec3(d * uSize, 1.0);
  vec2 p = h.xy / (h.z * uSize) + 0.5;
  vec2 picture = (p - (0.5 - 0.5 * uBox)) / uBox;
  vec2 px = uBox * uSize;
  float m;
  if (uMaskShape == 9) {
    m = textureLod(tMaskText, vUv, 0.0).a;
  } else {
    float shorter = min(px.x, px.y);
    m = smoothstep(0.0, 1.0, 0.5 - maskDistance(picture, px) / max(uMaskParams.x * shorter, 1.0));
  }
  if (uMaskParams.w > 0.5) m = 1.0 - m;
  float c = uHasPrev == 1 ? texture(tPrev, vUv).r : 0.0;
  float o = uMode == 1 ? c * (1.0 - m) : uMode == 2 ? min(c, m) : max(c, m);
  fragColor = vec4(o, o, o, 1.0);
}`;

/**
 * A track matte (S7.5) times the coverage so far (1 without masks): the source drawn whole in the
 * frame, read by its alpha or its BT.709 luma (of the premultiplied colour: over black), or the
 * opposite when inverted.
 */
const COVER_MATTE = /* glsl */ `
uniform sampler2D tPrev;
uniform int uHasPrev;
uniform sampler2D tSource;
uniform int uLuma;
uniform int uInvert;
in vec2 vUv;
out vec4 fragColor;
void main() {
  vec4 s = texture(tSource, vUv);
  float m = clamp(uLuma == 1 ? dot(s.rgb, vec3(0.2126, 0.7152, 0.0722)) : s.a, 0.0, 1.0);
  if (uInvert == 1) m = 1.0 - m;
  float o = (uHasPrev == 1 ? texture(tPrev, vUv).r : 1.0) * m;
  fragColor = vec4(o, o, o, 1.0);
}`;

/**
 * One sample of a text under a moving camera with motion blur (S7.4), added to the mean at its
 * weight, where its compounds' boxes have it.
 */
const SUM = /* glsl */ `
uniform sampler2D tImage;
uniform float uWeight;
uniform vec2 uSize;
uniform int uPlanes;
uniform vec3 uPlane[${MAX_CLIP_PLANES}];
in vec2 vUv;
out vec4 fragColor;
void main() {
  vec2 px = vec2(vUv.x, 1.0 - vUv.y) * uSize;
  for (int i = 0; i < ${MAX_CLIP_PLANES}; i++) {
    if (i >= uPlanes) break;
    if (dot(uPlane[i].xy, px) + uPlane[i].z < 0.0) discard;
  }
  fragColor = texture(tImage, vUv) * uWeight;
}`;

/** How deep track mattes nest (decision 0042): each level has targets of its own. */
const MATTE_LEVELS = 4;

/** Every draw of a list and of the compounds in it (bottom first). */
function flatDraws(draws: readonly LayerDraw[]): LayerDraw[] {
  return draws.flatMap((d) => (d.group ? flatDraws(d.group.members) : [d]));
}

/** The same, with both clips of a transition in its place: every picture a frame reads. */
function sidesOf(draws: readonly LayerDraw[]): LayerDraw[] {
  return flatDraws(draws).flatMap((d) =>
    d.transition ? [d.transition.from, d.transition.to] : [d],
  );
}

export class Compositor {
  private size: Size = { width: 2, height: 2 };
  private output: THREE.WebGLRenderTarget | null = null;
  /** The second composite target, made on the first non-normal blend. */
  private spare: THREE.WebGLRenderTarget | null = null;
  private blurTargets: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget] | null = null;
  private readonly layers = new Map<number, THREE.WebGLRenderTarget>();
  /** Per layer: the share of its target the picture covers (set at upload). */
  private readonly boxes = new Map<number, readonly [number, number]>();
  private background: BackgroundSettings = BLACK_BACKGROUND;
  private readonly normal = makeNormal(false);
  private readonly blended = makeBlended(false);
  /** The clip programs with the full mask (version 18), made when a clip's mask first needs it. */
  private full: { normal: Pass; blended: Pass } | null = null;
  private readonly blurFill = new Pass(BLUR_FILL, {
    tLayer: { value: null },
    uSmall: { value: new THREE.Vector2(2, 2) },
    uZoom: { value: 1 },
    uBox: { value: new THREE.Vector2(1, 1) },
  });
  private readonly blur = new Pass(BLUR, {
    tImage: { value: null },
    uStep: { value: new THREE.Vector2(1, 0) },
    uRadius: { value: 0 },
    uWeights: { value: new Array<number>(49).fill(0) },
  });
  private readonly copy = new Pass(COPY, { tImage: { value: null } });
  private readonly backgroundImage = new Pass(BACKGROUND_IMAGE, {
    tImage: { value: null },
    uScale: { value: new THREE.Vector2(1, 1) },
    uColor: { value: new THREE.Vector3() },
  });
  /** Background pictures (version 18), by file. */
  private readonly backgroundImages: BackgroundImages;
  /** A text mask's words placed in the frame, for the layer drawn now (version 18). */
  private maskText: THREE.WebGLRenderTarget | null = null;
  private maskTextFor: LayerDraw | null = null;
  /** Coverage targets per matte level (S7.5): two to combine into, one for the matte's source. */
  private readonly covers: (
    [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget, THREE.WebGLRenderTarget] | null
  )[] = [];
  /** The coverage `setMapping` binds for one draw (S7.5): its masks times its matte. */
  private boundCover: { draw: LayerDraw; texture: THREE.Texture } | null = null;
  private readonly coverMask = new Pass(COVER_MASK, {
    ...matteUniforms(),
    tPrev: { value: null },
    uHasPrev: { value: 0 },
    uMode: { value: 0 },
    uLayerFromFrame: { value: new THREE.Matrix3() },
    uSize: { value: new THREE.Vector2(2, 2) },
    uBox: { value: new THREE.Vector2(1, 1) },
  });
  private readonly coverMatte = new Pass(COVER_MATTE, {
    tPrev: { value: null },
    uHasPrev: { value: 0 },
    tSource: { value: null },
    uLuma: { value: 0 },
    uInvert: { value: 0 },
  });
  private readonly sum = new Pass(
    SUM,
    {
      tImage: { value: null },
      uWeight: { value: 1 },
      uSize: { value: new THREE.Vector2(2, 2) },
      uPlanes: { value: 0 },
      uPlane: { value: Array.from({ length: MAX_CLIP_PLANES }, () => new THREE.Vector3()) },
    },
    { add: true },
  );
  private readonly pick = new Pass(PICK, {
    tImage: { value: null },
    uAt: { value: new THREE.Vector2() },
  });
  /** The layer whose matte is shown instead of the picture (null: the picture). */
  private matte: number | null = null;
  private readonly mix = new Pass(MIX, {
    tBackdrop: { value: null },
    tImage: { value: null },
    uOpacity: { value: 1 },
  });
  private readonly grades = new GradeTextures();
  /** Pack effects and builtin.color as a pass (S3.2). */
  private readonly effects: EffectRuntime;
  /** Sticker pictures (S3.10). */
  private readonly stickers: StickerRuntime;
  /** Image files clips show (decision 0064). */
  readonly images: MediaImages;
  private readonly ownImages: MediaImages | null;
  /** The generator picture each layer's target holds, so an unchanged one is not made again. */
  private readonly generated = new Map<
    number,
    { target: THREE.WebGLRenderTarget; program: EffectProgram; key: string }
  >();
  /** Text clips (S4.3). */
  private readonly texts: TextRuntime;
  private readonly shapes: ShapeRuntime;
  /**
   * Scripted transitions (S3.9): loaded with the sandboxes the first time a scripted item is
   * given, so no bundle carries them before then. Null until loaded.
   */
  private scripted: ScriptedRuntime | null = null;
  /** The load, then every change to the scripted items in the order they were asked for. */
  private scriptedQueue: Promise<void> | null = null;
  private scriptBackend: ScriptBackend = "quickjs";
  private disposed = false;
  /** A clip as it sits in the frame, keyed and graded: what its pack effects read. */
  private placed: THREE.WebGLRenderTarget | null = null;
  /** A text's mean over a camera's blur samples (S7.4). */
  private textBlur: THREE.WebGLRenderTarget | null = null;
  /** A transition's two clips, each drawn whole as it sits in the frame. */
  private sides: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget] | null = null;
  /** Person masks (S11.1): refined to the picture's edges, and the cut-outs made with them. */
  private readonly persons: PersonMattes;
  /** The mask of each layer's picture, given for the next composite (`setPersons`). */
  private personOf: ReadonlyMap<number, PersonPicture> = new Map();
  /** Layers drawn cut out in this composite: what stands for their own picture. */
  private readonly cutOut = new Map<number, THREE.WebGLRenderTarget>();
  /** Counts the pictures put into layers' targets: a matte is worked out once for each. */
  private readonly serials = new Map<number, number>();
  private pictures = 0;
  /** A clip's person matte placed in the frame, for its pack effects (S11.2). */
  private personPlaced: THREE.WebGLRenderTarget | null = null;
  /** Layers refused a target because of the memory ceiling, since the last reset. */
  refused = 0;
  /**
   * Intermediates of isolated compounds (S7.2), one pair per nesting level (drawing is depth
   * first, so siblings reuse them); the second of a pair is made when a blend mode or an
   * adjustment layer inside needs it.
   */
  private readonly groupTargets: (THREE.WebGLRenderTarget | null)[][] = [];
  /** The nesting level drawn now (-1: the frame itself), and levels used by this composite. */
  private groupDepth = -1;
  private readonly groupsUsed = new Set<number>();
  /** Numbers of a draw's clip planes its isolated ancestors' pictures already apply. */
  private planeSkip = 0;
  /** Compounds drawn inlined without their group stages for want of memory, since the reset. */
  refusedGroups = 0;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly budget: MemoryBudget,
    /** Prefix for this compositor's budget entries, when there is more than one. */
    private readonly name = "",
    /** Called once for each pack effect that cannot run (it is skipped), with the reason. */
    private readonly onEffectError?: (key: string, message: string) => void,
    /** Called when a pack effect's images have been decoded (S3.4): the picture may change. */
    private readonly onEffectImages?: () => void,
    /** The project's image files, shared by the compositors of one renderer (decision 0064). */
    images?: MediaImages,
  ) {
    this.ownImages = images ? null : new MediaImages(renderer, budget, onEffectImages, name);
    this.images = images ?? (this.ownImages as MediaImages);
    this.effects = new EffectRuntime(renderer, budget, name, onEffectError, onEffectImages);
    this.stickers = new StickerRuntime(renderer, onEffectImages, this.images);
    this.shapes = new ShapeRuntime(renderer, budget, name);
    this.texts = new TextRuntime(renderer, budget, name, onEffectImages, onEffectError);
    this.backgroundImages = new BackgroundImages(budget, name, onEffectImages);
    this.persons = new PersonMattes(renderer, budget, name);
    this.effects.setProgram(BUILTIN_COLOR, colorUniforms);
  }

  /**
   * Gives the compositor a pack item clips name by `key` (an effect or transition, or a scripted
   * transition), or takes it away (null).
   */
  setEffectItem(key: string, data: PackItemData | null): void {
    if (isScripted(data)) {
      this.effects.setItem(key, null);
      this.withScripted((s) => s.setItem(key, data));
    } else {
      if (this.scriptedQueue) this.withScripted((s) => s.setItem(key, null));
      this.effects.setItem(key, data);
    }
  }

  /** Gives the compositor a sticker clips name by `key`, or takes it away (null). */
  setSticker(key: string, data: StickerData | null): void {
    this.stickers.set(key, data);
  }

  /**
   * Gives the compositor a background picture by its file (images/<name>), or takes it away
   * (null). A picture background whose picture is not given (or not decoded yet) shows its colour.
   */
  setBackgroundImage(file: string, data: BackgroundImageData | null): void {
    this.backgroundImages.set(file, data);
  }

  /** Resolves once every background picture given so far is decoded (export waits for it). */
  backgroundReady(): Promise<void> {
    return this.backgroundImages.ready();
  }

  /** Gives every font text clips may use (text-layouts.ts), replacing what was given before. */
  setTextFonts(fonts: readonly TextFontData[]): void {
    this.texts.setFonts(fonts);
  }

  /**
   * Gives the compositor a text-related pack item texts name by `key` (`pack/item@version`): a
   * `textAnimation` (S4.5) or a `captionStyle` (S4.8); null takes it away. A text naming an item
   * that was not given (or another copy than its pin) draws without it.
   */
  setTextItem(key: string, data: TextItemData | null): void {
    this.texts.setItem(key, data);
  }

  /** Resolves once the given texts can be drawn (fonts loaded, laid out); export waits for it. */
  /** Waits for texts' fonts and layouts; the fonts still missing (see `TextLayouts.ready`). */
  textReady(texts: readonly { text: GraphText; time: number }[]): Promise<string[]> {
    return this.texts.ready(texts, this.size);
  }

  /** CPU milliseconds of each text layer drawn since the last call (the HUD and the bench). */
  textStats(): TextDrawStats {
    return this.texts.takeStats();
  }

  stickersReady(): Promise<void> {
    return this.stickers.ready();
  }

  /** Runs `change` on the scripted runtime, loading it first if need be; in the order asked. */
  private withScripted(change: (runtime: ScriptedRuntime) => void): void {
    this.scriptedQueue ??= import("./scripted-runtime").then(({ ScriptedRuntime }) => {
      if (this.disposed) return;
      this.scripted = new ScriptedRuntime(
        this.renderer,
        this.budget,
        this.name,
        this.onEffectError,
        this.onEffectImages,
      );
      this.scripted.backend = this.scriptBackend;
    });
    this.scriptedQueue = this.scriptedQueue.then(() => {
      if (this.scripted) change(this.scripted);
    });
  }

  /**
   * Which sandbox scripted items given from now on run in (S3.9 prototypes; QuickJS by default).
   * With "worker", `prepare` must be awaited before each composite that draws one.
   */
  setScriptBackend(backend: ScriptBackend): void {
    this.scriptBackend = backend;
    if (this.scripted) this.scripted.backend = backend;
  }

  /** The scripted runtime once loaded (after `effectsReady`), for the prototype's checks. */
  get scriptedRuntime(): ScriptedRuntime | null {
    return this.scripted;
  }

  /** Resolves once every pack effect's images are decoded and every script has started. */
  async effectsReady(): Promise<void> {
    await this.scriptedQueue;
    await Promise.all([this.effects.ready(), this.scripted?.ready()]);
  }

  /**
   * For scripted items in an asynchronous sandbox: asks for what `draws` will need. Nothing to do
   * with QuickJS, which answers during the draw.
   */
  async prepare(draws: readonly LayerDraw[]): Promise<void> {
    for (const draw of draws) {
      const tr = draw.transition;
      if (!tr) continue;
      const key = effectItemKey(tr.pair.use);
      if (!this.scripted?.has(key)) continue;
      const { width, height } = this.size;
      const host = transitionHostValues(tr.pair, tr.pair.use, tr.t, width, height);
      await this.scripted.prepare(key, { use: tr.pair.use, start: tr.pair.start, host }, this.size);
    }
  }

  /** Effects that cannot run, and the time per frame of those that ran since the last call. */
  effectStatus(): EffectStatus[] {
    return [...this.effects.status(), ...(this.scripted?.status() ?? [])];
  }

  get texture(): THREE.Texture | null {
    return this.output?.texture ?? null;
  }

  /** Sets the working size. Existing layer pictures are dropped; the caller redraws them. */
  resize(size: Size): void {
    this.size = size;
    for (const layer of [...this.layers.keys()]) this.releaseLayer(layer);
    this.output?.dispose();
    this.output = null;
    this.releaseSpare();
    this.releaseBlur();
    this.releasePlaced();
    this.releaseSides();
    this.releaseMaskText();
    this.releaseTextBlur();
    this.releaseCovers();
    this.releaseGroups();
    this.releasePersons();
    this.effects.releaseTargetsAll();
    this.scripted?.releaseTargetsAll();
    this.texts.releaseTargets();
    this.shapes.releaseTargets();
    if (
      this.budget.reserve(`${this.name}composite`, halfFloatTargetBytes(size.width, size.height))
    ) {
      this.output = makeTarget(size.width, size.height);
    } else {
      this.refused++;
    }
  }

  /** Gives the compositor a LUT by its id, or takes it away (null). */
  setLut(id: string, lut: LutData | null): void {
    this.grades.setLut(id, lut);
  }

  /** Shows `layer`'s matte (its alpha as grey) instead of the picture; null shows the picture. */
  setMatte(layer: number | null): void {
    this.matte = layer;
  }

  /** What fills the frame behind the layers. */
  setBackground(background: BackgroundSettings): void {
    this.background = { ...background };
    if (background.kind !== "blur") this.releaseBlur();
  }

  /**
   * The target for `layer`'s picture, allocated on first use; null past the memory ceiling. It has
   * the frame's shape at `share` of its size (S7.1: a sticker shown small keeps a small picture;
   * decoded frames use the whole size). The mapping reads it by texture coordinates, so its size
   * changes only how sharp the picture is.
   */
  layerTarget(layer: number, share = 1): THREE.WebGLRenderTarget | null {
    const width = Math.max(1, Math.ceil(this.size.width * share));
    const height = Math.max(1, Math.ceil(this.size.height * share));
    // Whoever asks is about to write it: a generator's picture there is no longer held.
    this.generated.delete(layer);
    const existing = this.layers.get(layer);
    if (existing && existing.width === width && existing.height === height) return existing;
    if (existing) this.releaseLayer(layer, false);
    if (!this.budget.reserve(`${this.name}layer ${layer}`, halfFloatTargetBytes(width, height))) {
      this.refused++;
      return null;
    }
    const target = makeTarget(width, height);
    this.layers.set(layer, target);
    return target;
  }

  /** Records how much of `layer`'s target its picture covers (what the uploader returned). */
  setPictureBox(layer: number, box: readonly [number, number]): void {
    this.boxes.set(layer, box);
    this.stickers.forget(layer);
    this.serials.set(layer, ++this.pictures);
  }

  /**
   * The AI inputs a clip's drawing reads (S11.2): its cut-out's, and those of its enabled pack
   * effects that can run.
   */
  inputsOf(transform: Transform): FrameInput[] {
    const inputs = new Set<FrameInput>(transform.cutout ? ["personMask"] : []);
    for (const use of transform.effects ?? [])
      for (const input of usableProgram(use, this.effects.program(effectItemKey(use)))?.aiInputs ??
        [])
        inputs.add(input);
    return [...inputs];
  }

  /**
   * The person masks of the pictures now in the layers' targets, by layer, for the composites
   * that follow. A layer left out has none: its cut-out and the effects that read the mask are
   * left out, and the clip is drawn without them.
   */
  setPersons(persons: ReadonlyMap<number, PersonPicture>): void {
    this.personOf = persons;
  }

  /** What a layer draws: its cut-out when it has one, else its own picture. */
  private pictureOf(layer: number): THREE.WebGLRenderTarget | undefined {
    return this.cutOut.get(layer) ?? this.layers.get(layer);
  }

  private matteLayer(layer: number): MatteLayer | null {
    const target = this.layers.get(layer);
    if (!target) return null;
    return {
      layer,
      target,
      box: this.boxes.get(layer) ?? [1, 1],
      serial: this.serials.get(layer) ?? 0,
    };
  }

  /** Makes the cut-outs of this composite's layers (S11.1). */
  private prepareCutOuts(draws: readonly LayerDraw[]): void {
    this.cutOut.clear();
    const used = new Set<number>();
    for (const draw of everyDraw(draws)) {
      const person = this.personOf.get(draw.layer);
      if (!person || this.inputsOf(draw.transform).length === 0) continue;
      used.add(draw.layer);
      const of = draw.transform.cutout ? this.matteLayer(draw.layer) : null;
      const cut = of && this.persons.cut(of, person, draw.transform.cutout as CutoutValues);
      if (cut) this.cutOut.set(draw.layer, cut);
    }
    this.persons.keepOnly(used);
    if (used.size === 0) this.releasePersonPlaced();
  }

  /**
   * A clip's person matte as it sits in the frame, for `u_personMask`: the matte drawn through the
   * clip's own placement, black everywhere else. Null without a mask or memory.
   */
  private placePerson(draw: LayerDraw): THREE.Texture | null {
    const person = this.personOf.get(draw.layer);
    const of = person && this.matteLayer(draw.layer);
    const matte = of && this.persons.matte(of, person);
    if (!matte) return null;
    const { width, height } = this.size;
    if (!this.personPlaced) {
      if (!this.budget.reserve(`${this.name}person`, halfFloatTargetBytes(width, height) / 2)) {
        this.refused++;
        return null;
      }
      this.personPlaced = makeTarget(width, height, true);
    }
    const r = this.renderer;
    r.setRenderTarget(this.personPlaced);
    r.setClearColor(new THREE.Color(0, 0, 0), 0);
    r.clear(true, false, false);
    const pass = this.passesFor(null).normal;
    const u = pass.uniforms;
    this.setMapping(u, matte, draw);
    applyMatte(u, null, null, null);
    for (const name of ["uGradeOn", "uCoverOn", "uMatte", "uProcessed"])
      (u[name] as THREE.IUniform).value = 0;
    (u["uOpacity"] as THREE.IUniform).value = 1;
    pass.run(r, this.personPlaced);
    return this.personPlaced.texture;
  }

  private releasePersonPlaced(): void {
    this.personPlaced?.dispose();
    this.personPlaced = null;
    this.budget.release(`${this.name}person`);
  }

  private releasePersons(): void {
    this.persons.releaseAll();
    this.cutOut.clear();
    this.releasePersonPlaced();
  }

  releaseLayer(layer: number, forget = true): void {
    this.layers.get(layer)?.dispose();
    this.layers.delete(layer);
    if (forget) this.boxes.delete(layer);
    this.budget.release(`${this.name}layer ${layer}`);
  }

  /** Draws `draws` (bottom first) over the background into the composite target. */
  composite(draws: readonly LayerDraw[]): void {
    if (!this.output) return;
    this.texts.beginFrame();
    const r = this.renderer;
    // Stickers' and generators' pictures go into their layers' targets first, as decoded frames are
    // uploaded.
    const unready = new Set(sidesOf(draws).filter((d) => !this.drawMade(d)));
    if (unready.size > 0) draws = withoutDraws(draws, unready);
    this.prepareCutOuts(draws);
    r.setRenderTarget(this.output);
    if (this.matte !== null) {
      this.drawMatte(flatDraws(draws).find((d) => d.layer === this.matte && !d.adjustment));
      return;
    }
    const [red, green, blue] = hexColor(this.background.color);
    r.setClearColor(new THREE.Color(red, green, blue), 1);
    r.clear(true, false, false);
    const bottom = draws.find((d) => this.layers.has(d.layer));
    if (this.background.kind === "blur" && bottom) this.drawBlurredFill(bottom.layer);
    if (this.background.kind === "image") this.drawBackgroundImage();
    this.groupsUsed.clear();
    this.drawAll(draws);
    // An intermediate no compound used in this frame is given back (S7.2).
    this.groupTargets.forEach((_, depth) => {
      if (!this.groupsUsed.has(depth)) this.releaseGroup(depth);
    });
  }

  /**
   * Draws in order. Shapes that follow one another with nothing of their own to go through
   * (`plainShape`) go straight over the composite together: what each would add through a picture
   * of its own, without a picture, two clears and three draws a shape (decision 0057).
   */
  private drawAll(draws: readonly LayerDraw[]): void {
    let run: ShapeScene[] = [];
    const flush = () => {
      if (run.length > 0 && this.output) this.shapes.drawOver(run, this.output);
      run = [];
    };
    for (const draw of draws) {
      const scene = this.plainShape(draw);
      if (scene) run.push(scene);
      else {
        flush();
        this.drawOne(draw);
      }
    }
    flush();
  }

  /**
   * A shape's scene when its paints can go over the composite as they are: no effects, mask,
   * matte, blend mode, motion blur or compound's box, and no opacity over several paints (those
   * would show through each other).
   */
  private plainShape(draw: LayerDraw): ShapeScene | null {
    const { shape, transform: t } = draw;
    if (!shape || draw.group || draw.adjustment || draw.transition || draw.motion) return null;
    if (draw.matte || t.mask || t.masks?.length || t.opacity <= 0) return null;
    if (blendIndex(t.blend) !== 0 || this.packSteps(draw).length > 0) return null;
    const { width, height } = this.size;
    if (layerPlanes(t, width, height, this.planeSkip).length > 0) return null;
    const paints = Object.values(shape.shape.nodes).filter(
      (node) => (node.kind === "fill" || node.kind === "stroke") && node.enabled,
    );
    if (t.opacity < 1 && paints.length > 1) return null;
    const scene = shapeSceneAt(shape.shape, shape.time, t, this.size);
    return t.opacity >= 1
      ? scene
      : { ...scene, paints: scene.paints.map((p) => ({ ...p, opacity: p.opacity * t.opacity })) };
  }

  /** One draw of a frame over the composite so far. */
  private drawOne(draw: LayerDraw): void {
    if (draw.group) this.drawGroup(draw);
    else if (draw.adjustment) this.drawAdjustment(draw);
    else if (draw.transition) this.drawTransition(draw);
    else if (draw.text || draw.shape) this.drawInk(draw);
    else this.drawLayer(draw);
  }

  /**
   * An isolated compound (S7.2, decision 0041): its members drawn into the intermediate of its
   * nesting level (frame space, at the output's resolution, cleared), clipped only by the boxes
   * of compounds inside it; then the intermediate over the composite with the compound's grade
   * and pack effects (as an adjustment layer runs them), mask, opacity and blend, within its
   * footprint when nothing can reach past it. Past the memory ceiling the members are drawn
   * inlined without the compound's own stages, and counted.
   */
  private drawGroup(draw: LayerDraw): void {
    const group = draw.group;
    const t = draw.transform;
    if (!group || !this.output || t.opacity <= 0) return;
    const depth = group.depth;
    const target = this.groupTarget(depth);
    if (!target) {
      this.refusedGroups++;
      this.drawAll(group.members);
      return;
    }
    this.groupsUsed.add(depth);
    const r = this.renderer;
    r.setRenderTarget(target);
    r.setClearColor(new THREE.Color(0, 0, 0), 0);
    r.clear(true, false, false);
    const saved = { output: this.output, spare: this.spare, depth: this.groupDepth };
    const skip = this.planeSkip;
    this.output = target;
    this.spare = this.groupTargets[depth]?.[1] ?? null;
    this.groupDepth = depth;
    this.planeSkip = 12 * (depth + 1);
    try {
      this.drawAll(group.members);
    } finally {
      // Blend modes inside swap the pair: keep both, whichever holds the result.
      this.groupTargets[depth] = [this.output, this.spare];
      const result = this.output;
      this.output = saved.output;
      this.spare = saved.spare;
      this.groupDepth = saved.depth;
      this.planeSkip = skip;
      this.drawGroupPicture(draw, result as THREE.WebGLRenderTarget);
    }
  }

  /** An isolated compound's intermediate over the composite (see `drawGroup`). */
  private drawGroupPicture(draw: LayerDraw, picture: THREE.WebGLRenderTarget): void {
    const t = draw.transform;
    // The compound's own track matte and masks (S7.5): its coverage, in frame space as the
    // intermediate is.
    this.bindCover(draw, 0);
    const steps: EffectStep[] = [];
    const color = this.effects.program(BUILTIN_COLOR_KEY);
    if (color && colorIsOn(this.grades, t))
      steps.push({
        program: color,
        params: {},
        host: { frame: 0, time: 0, width: this.size.width, height: this.size.height, seed: 0 },
        bind: (u) => bindColor(this.grades, u, t, draw.seed ?? 0),
      });
    const ordered = bySlot([
      ...steps.map((step) => ({ ...step, slot: step.program.slot })),
      ...this.packSteps(draw).map((step) => ({ ...step, slot: step.program.slot })),
    ]);
    const processed =
      (ordered.length > 0 ? this.effects.run(ordered, picture.texture, this.size) : null) ??
      picture.texture;
    this.prepareMask(draw);
    const mode = blendIndex(t.blend);
    const bounds =
      ordered.length === 0 && mode === 0 && !needsFullMask(t.mask)
        ? placedBounds(t, draw.group?.box ?? [1, 1], this.size, draw.motion)
        : null;
    this.drawPicture(picture, draw, processed, mode, true, bounds);
  }

  /** The intermediate of nesting level `depth`; null past the memory ceiling. */
  private groupTarget(depth: number): THREE.WebGLRenderTarget | null {
    const pair = this.groupTargets[depth];
    const existing = pair?.[0];
    if (existing) return existing;
    const { width, height } = this.size;
    if (
      !this.budget.reserve(`${this.name}compound ${depth}`, halfFloatTargetBytes(width, height))
    ) {
      this.refused++;
      return null;
    }
    const target = makeTarget(width, height);
    this.groupTargets[depth] = [target, pair?.[1] ?? null];
    return target;
  }

  private releaseGroup(depth: number): void {
    const pair = this.groupTargets[depth];
    if (!pair) return;
    for (const target of pair) target?.dispose();
    this.groupTargets[depth] = [];
    this.budget.release(`${this.name}compound ${depth}`);
    this.budget.release(`${this.name}compound ${depth} 2`);
  }

  private releaseGroups(): void {
    this.groupTargets.forEach((_, depth) => this.releaseGroup(depth));
    this.groupTargets.length = 0;
  }

  /** A sticker's or a generator's picture into its target; true for any other draw. */
  private drawMade(draw: LayerDraw): boolean {
    if (draw.sticker) return this.drawSticker(draw);
    return draw.generator ? this.drawGenerator(draw.layer, draw.generator) : true;
  }

  /**
   * A generator's picture (S12.1) into its layer's target, at the frame's size, unless the target
   * still holds it; false when it cannot be made: its pack is missing, is not the pinned copy or
   * does not compile, or there is no memory. The clip then draws nothing.
   */
  private drawGenerator(layer: number, { use, time }: { use: EffectUse; time: number }): boolean {
    const held = this.generated.get(layer);
    const program = usableProgram(use, this.effects.program(effectItemKey(use)));
    const target = program?.kind === "generator" ? this.layerTarget(layer) : null;
    if (!program || !target) return false;
    // The target no longer holds a sticker or an image drawn there before.
    this.stickers.forget(layer);
    this.boxes.set(layer, [1, 1]);
    const host = generatorHostValues(use, time, target.width, target.height);
    const key = JSON.stringify([program.key, use.params, host]);
    if (held?.target !== target || held.key !== key || held.program !== program) {
      if (!this.effects.runGenerator({ program, params: use.params, host }, target)) return false;
    }
    this.generated.set(layer, { target, program, key });
    return true;
  }

  /** A sticker's picture into its layer's target; false when it cannot be drawn (not ready). */
  private drawSticker(draw: LayerDraw): boolean {
    const sticker = draw.sticker;
    if (!sticker) return false;
    const share = footprintShare(draw.transform, draw.motion);
    const image = isMediaImageKey(sticker.key) ? this.images.at(sticker.key, sticker.time) : null;
    // A photo has more to show than the frame's pixels: zoomed into, it keeps twice the frame's
    // size where its own size and the memory allow.
    const zoomed =
      image !== null &&
      share === 1 &&
      largestScale(draw.transform, draw.motion) > 1 &&
      Math.max(image.size.width / this.size.width, image.size.height / this.size.height) > 1 &&
      2 * Math.max(this.size.width, this.size.height) <= this.renderer.capabilities.maxTextureSize;
    const target =
      (zoomed ? this.layerTarget(draw.layer, 2) : null) ?? this.layerTarget(draw.layer, share);
    if (!target) return false;
    const { fit } = draw.transform;
    const box = this.stickers.draw(draw.layer, sticker.key, sticker.time, target, fit);
    if (!box) return false;
    this.boxes.set(draw.layer, box);
    return true;
  }

  /** One clip over the composite so far, with its effects, mask, opacity and blend mode. */
  private drawLayer(draw: LayerDraw): void {
    const target = this.pictureOf(draw.layer);
    const t = draw.transform;
    if (!target || !this.output || t.opacity <= 0) return;
    this.bindCover(draw, 0);
    this.prepareMask(draw);
    const processed = this.runClipEffects(target, draw);
    const mode = blendIndex(t.blend);
    // S7.1: a picture drawn as it is over the composite (no effects, a normal blend, a mask
    // that stays inside it) changes no pixel outside its placed picture, so only those are drawn.
    const bounds =
      !processed && mode === 0 && !needsFullMask(t.mask)
        ? placedBounds(t, this.boxes.get(draw.layer) ?? [1, 1], this.size, draw.motion)
        : null;
    this.drawPicture(target, draw, processed, mode, true, bounds);
  }

  /**
   * A text or a shape: drawn placed in the frame, its pack effects over that picture, then the
   * picture over the composite with its mask, opacity and blend mode (the "processed" path a clip
   * with effects takes). Nothing while its fonts load.
   */
  private drawInk(draw: LayerDraw): void {
    const t = draw.transform;
    if (!this.output || t.opacity <= 0) return;
    this.bindCover(draw, 0);
    // The mask's words first: the text runtime draws the clip's own text into the same picture.
    this.prepareMask(draw);
    const steps = this.packSteps(draw);
    const mode = blendIndex(t.blend);
    // S7.1: with no effects, mask or blend mode, nothing reads the picture beyond its
    // ink, so only that part is drawn, and only that part of the composite.
    const bounded = steps.length === 0 && mode === 0 && !t.mask;
    const picture = this.inkPicture(draw, bounded);
    if (!picture) return;
    const processed =
      (steps.length > 0 ? this.effects.run(steps, picture.texture, this.size) : null) ??
      picture.texture;
    const region = bounded ? this.inkRegion : null;
    this.drawPicture(picture, draw, processed, mode, true, region);
  }

  /**
   * A text's or a shape's picture placed in the frame; with motion blur (S5.6, S7.4) its mean
   * over the samples, each clipped by its own compounds' boxes. Null while a text's fonts load,
   * and for a shape out of the frame (`bounded` only). Without memory for the mean, it is drawn
   * once, where the frame has it. `inkRegion` is the part of it that holds ink (null: take it
   * all).
   */
  private inkPicture(draw: LayerDraw, bounded = false): THREE.WebGLRenderTarget | null {
    const { text, shape } = draw;
    const runtime = text ? this.texts : this.shapes;
    const ink = (at: Transform, part: boolean) =>
      text
        ? this.texts.draw(text.text, text.time, at, this.size, part)
        : shape
          ? this.shapes.draw(shapeSceneAt(shape.shape, shape.time, at, this.size), this.size, part)
          : null;
    const t = draw.transform;
    const motion = draw.motion?.slice(0, MAX_MOTION_SAMPLES);
    const sum = motion ? this.textBlurTarget() : null;
    if (!motion || !sum) {
      const picture = ink(t, bounded);
      this.inkRegion = bounded ? runtime.lastRegion() : null;
      return picture;
    }
    const r = this.renderer;
    r.setRenderTarget(sum);
    r.setClearColor(new THREE.Color(0, 0, 0), 0);
    r.clear(true, false, false);
    const u = this.sum.uniforms;
    let region: PixelRect | null = null;
    for (const p of motion) {
      const at = { ...t, ...p };
      // Only each sample's own ink is drawn and added: the mean is clear everywhere else.
      const picture = ink(at, true);
      // A shape outside the frame at this sample adds nothing to the mean.
      if (!picture && shape) continue;
      if (!picture) return null;
      const inked = runtime.lastRegion();
      region = unionRect(region, inked);
      (u["tImage"] as THREE.IUniform).value = picture.texture;
      (u["uWeight"] as THREE.IUniform).value = 1 / motion.length;
      (u["uSize"]?.value as THREE.Vector2).set(this.size.width, this.size.height);
      setPlanes(u, layerPlanes(at, this.size.width, this.size.height, this.planeSkip));
      withinRect(r, sum, inked, () => this.sum.run(r, sum));
    }
    this.inkRegion = region;
    return sum;
  }

  private inkRegion: PixelRect | null = null;

  /** The mean of a blurred text's or shape's samples; null past the memory ceiling. */
  private textBlurTarget(): THREE.WebGLRenderTarget | null {
    if (this.textBlur) return this.textBlur;
    const { width, height } = this.size;
    if (!this.budget.reserve(`${this.name}text blur`, halfFloatTargetBytes(width, height))) {
      this.refused++;
      return null;
    }
    this.textBlur = makeTarget(width, height);
    return this.textBlur;
  }

  private releaseTextBlur(): void {
    this.textBlur?.dispose();
    this.textBlur = null;
    this.budget.release(`${this.name}text blur`);
  }

  /**
   * Draws a layer into the composite through the mapping pass: from its own picture, or (with
   * `processed`) from a picture of the frame already made of it. `own` false draws `processed`
   * as it is (no mask, full opacity): a transition's result.
   */
  private drawPicture(
    target: THREE.WebGLRenderTarget,
    draw: LayerDraw,
    processed: THREE.Texture | null,
    mode: number,
    own: boolean,
    /** Only these pixels of the composite can change (a normal blend only): the rest is left. */
    bounds: PixelRect | null = null,
  ): void {
    if (!this.output) return;
    const spare = mode === 0 ? null : this.spareTarget();
    const passes = this.passesFor(own ? draw : null);
    const pass = spare ? passes.blended : passes.normal;
    this.setMapping(pass.uniforms, target, draw);
    bindColor(this.grades, pass.uniforms, draw.transform, draw.seed ?? 0);
    (pass.uniforms["uMatte"] as THREE.IUniform).value = 0;
    (pass.uniforms["uProcessed"] as THREE.IUniform).value = processed ? 1 : 0;
    (pass.uniforms["tProcessed"] as THREE.IUniform).value = processed;
    if (!own) {
      (pass.uniforms["uMaskOn"] as THREE.IUniform).value = 0;
      (pass.uniforms["uCoverOn"] as THREE.IUniform).value = 0;
      (pass.uniforms["uOpacity"] as THREE.IUniform).value = 1;
    }
    if (spare) {
      (pass.uniforms["tBackdrop"] as THREE.IUniform).value = this.output.texture;
      (pass.uniforms["uMode"] as THREE.IUniform).value = mode;
      pass.run(this.renderer, spare);
      this.spare = this.output;
      this.output = spare;
    } else {
      const output = this.output;
      withinRect(this.renderer, output, bounds, () => pass.run(this.renderer, output));
    }
  }

  /**
   * A transition (see the top): both clips drawn whole into pictures of their own, the item over
   * the two, the result over the composite. When the item cannot run (unknown, does not compile,
   * no memory) the nearer clip is drawn as a plain cut.
   */
  private drawTransition(draw: LayerDraw): void {
    const tr = draw.transition;
    const target = this.layers.get(draw.layer);
    if (!tr || !target) return;
    const { width, height } = this.size;
    const host = {
      ...transitionHostValues(tr.pair, tr.pair.use, tr.t, width, height),
      // Its outgoing clip's before the cut, its incoming clip's after (decision 0043).
      layerScale: outerScale((tr.t < tr.pair.at ? tr.from : tr.to).transform, width, height),
    };
    const key = effectItemKey(tr.pair.use);
    if (this.scripted?.has(key)) {
      const sides = this.sideTargets();
      const result =
        sides &&
        this.drawWhole(tr.from, sides[0]) &&
        this.drawWhole(tr.to, sides[1]) &&
        this.scripted.runTransition(
          key,
          { use: tr.pair.use, start: tr.pair.start, host },
          sides[0].texture,
          sides[1].texture,
          this.size,
        );
      if (!result) {
        this.drawLayer((host.progress ?? 0) < 0.5 ? tr.from : tr.to);
        return;
      }
      const a = tr.from.transform.blend;
      this.drawPicture(
        target,
        draw,
        result,
        a === tr.to.transform.blend ? blendIndex(a) : 0,
        false,
      );
      return;
    }
    // A pinned transition, like an effect, runs only from a copy with the pinned hash (S3.5).
    const usable = usableProgram(tr.pair.use, this.effects.program(key));
    // No AI inputs for transitions yet (S11.2): one that reads them is a plain cut.
    if (usable?.aiInputs) this.reportInputs(usable);
    const program = usable?.aiInputs ? null : usable;
    const sides = program?.kind === "transition" ? this.sideTargets() : null;
    const result =
      program &&
      sides &&
      this.drawWhole(tr.from, sides[0]) &&
      this.drawWhole(tr.to, sides[1]) &&
      this.effects.runTransition(
        { program, params: tr.pair.use.params, host },
        sides[0].texture,
        sides[1].texture,
        this.size,
      );
    if (!result) {
      this.drawLayer((host.progress ?? 0) < 0.5 ? tr.from : tr.to);
      return;
    }
    const a = tr.from.transform.blend;
    this.drawPicture(target, draw, result, a === tr.to.transform.blend ? blendIndex(a) : 0, false);
  }

  /**
   * Draws one clip whole (effects, masks, matte, opacity; no blend) into a cleared picture of the
   * frame. `level` is how deep in track mattes the draw is; `opaque` leaves out the opacity (a
   * matte's source is read without it, decision 0042).
   */
  private drawWhole(
    draw: LayerDraw,
    into: THREE.WebGLRenderTarget,
    level = 0,
    opaque = false,
  ): boolean {
    const r = this.renderer;
    const target = this.pictureOf(draw.layer);
    this.bindCover(draw, level);
    this.prepareMask(draw);
    const processed = target ? this.runClipEffects(target, draw) : null;
    r.setRenderTarget(into);
    r.setClearColor(new THREE.Color(0, 0, 0), 0);
    r.clear(true, false, false);
    if (!target || (!opaque && draw.transform.opacity <= 0)) return true;
    const pass = this.passesFor(draw).normal;
    const u = pass.uniforms;
    this.setMapping(u, target, draw);
    if (opaque) (u["uOpacity"] as THREE.IUniform).value = 1;
    bindColor(this.grades, u, draw.transform, draw.seed ?? 0);
    (u["uMatte"] as THREE.IUniform).value = 0;
    (u["uProcessed"] as THREE.IUniform).value = processed ? 1 : 0;
    (u["tProcessed"] as THREE.IUniform).value = processed;
    pass.run(r, into);
    return true;
  }

  /**
   * The clip programs for `draw`: the plain ones unless its mask needs the full mask (null: a
   * draw with no mask of its own).
   */
  private passesFor(draw: LayerDraw | null): { normal: Pass; blended: Pass } {
    const passes = needsFullMask(draw?.transform.mask)
      ? (this.full ??= { normal: makeNormal(true), blended: makeBlended(true) })
      : { normal: this.normal, blended: this.blended };
    // A value never used before for every draw (see `matteGlsl`): drawn again and again with
    // the same uniforms, a clip's program now and then draws nothing on Direct3D 11 (NVIDIA).
    // Two values taking turns do not stop it.
    this.drawSerial = (this.drawSerial + 1) % 0x40000000;
    for (const pass of [passes.normal, passes.blended])
      (pass.uniforms["uDrawSerial"] as THREE.IUniform).value = this.drawSerial;
    return passes;
  }

  /** Counts the clip draws (`passesFor`). */
  private drawSerial = 0;

  /** The two pictures a transition's clips are drawn into; null past the memory ceiling. */
  private sideTargets(): [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget] | null {
    if (this.sides) return this.sides;
    const { width, height } = this.size;
    if (!this.budget.reserve(`${this.name}transition`, 2 * halfFloatTargetBytes(width, height))) {
      this.refused++;
      return null;
    }
    this.sides = [makeTarget(width, height), makeTarget(width, height)];
    return this.sides;
  }

  private releaseSides(): void {
    if (!this.sides) return;
    for (const target of this.sides) target.dispose();
    this.sides = null;
    this.budget.release(`${this.name}transition`);
  }

  /** The matte view: `draw`'s alpha as grey on black (black when the layer is not drawn). */
  private drawMatte(draw: LayerDraw | undefined): void {
    const r = this.renderer;
    r.setClearColor(new THREE.Color(0, 0, 0), 1);
    r.clear(true, false, false);
    const target = draw && this.pictureOf(draw.layer);
    if (!draw || !target || !this.output) return;
    this.bindCover(draw, 0);
    this.prepareMask(draw);
    r.setRenderTarget(this.output);
    const pass = this.passesFor(draw).normal;
    const u = pass.uniforms;
    this.setMapping(u, target, draw);
    // The grade does not change alpha: it is left out.
    (u["uGradeOn"] as THREE.IUniform).value = 0;
    (u["uProcessed"] as THREE.IUniform).value = 0;
    (u["uMatte"] as THREE.IUniform).value = 1;
    pass.run(r, this.output);
    (u["uMatte"] as THREE.IUniform).value = 0;
  }

  /**
   * The eyedropper: the colour of `layer`'s own picture (before its key, grade and mask) under
   * the point (x, y) of the frame (0..1 from the top left) where `transform` draws it. 8-bit
   * straight RGBA, or null where the layer's picture is not.
   */
  pickSource(
    layer: number,
    transform: Transform,
    x: number,
    y: number,
  ): [number, number, number, number] | null {
    const target = this.layers.get(layer);
    if (!target) return null;
    const { width, height } = this.size;
    const box = this.boxes.get(layer) ?? [1, 1];
    // As the output pixel whose centre is at the point.
    const uv = layerCoordinate(transform, width, height, x * width - 0.5, y * height - 0.5, box);
    if (!uv) return null;
    const out = makeTarget(1, 1, true);
    try {
      (this.pick.uniforms["tImage"] as THREE.IUniform).value = target.texture;
      (this.pick.uniforms["uAt"]?.value as THREE.Vector2).set(uv[0], 1 - uv[1]);
      this.pick.run(this.renderer, out);
      const pixel = new Uint8Array(4);
      this.renderer.readRenderTargetPixels(out, 0, 0, 1, 1, pixel);
      return [pixel[0] ?? 0, pixel[1] ?? 0, pixel[2] ?? 0, pixel[3] ?? 0];
    } finally {
      out.dispose();
    }
  }

  /** The pack effects of a draw that can run, in slot order (the user's order within a slot). */
  private packSteps(draw: LayerDraw): EffectStep[] {
    const t = draw.transform;
    // Worked out for the first effect that reads it; the others share it.
    let person: THREE.Texture | null | undefined;
    const steps: (EffectStep & { slot: EffectStep["program"]["slot"] })[] = [];
    for (const use of t.effects ?? []) {
      const program = usableProgram(use, this.effects.program(effectItemKey(use)));
      if (program?.kind !== "effect") continue;
      let pictures: Record<string, THREE.Texture> | undefined;
      if (program.aiInputs) {
        // Only a clip's own footage has people in it here: a text, a sticker, an adjustment layer
        // or a compound has no mask, and the effect is left out, as while a mask is not there.
        if (program.aiInputs.some((input) => input !== "personMask")) {
          this.reportInputs(program);
          continue;
        }
        const own =
          !draw.adjustment &&
          !draw.group &&
          !draw.text &&
          !draw.sticker &&
          !draw.generator &&
          !draw.shape;
        person ??= own ? this.placePerson(draw) : null;
        if (!person) continue;
        pictures = { u_personMask: person };
      }
      steps.push({
        ...(pictures ? { pictures } : {}),
        program,
        slot: program.slot,
        params: use.params,
        host: {
          ...hostValues(use, draw.clipTime ?? 0, this.size.width, this.size.height),
          // An adjustment layer is in screen space (decision 0043).
          layerScale: draw.adjustment ? 1 : outerScale(t, this.size.width, this.size.height),
        },
      });
    }
    return bySlot(steps);
  }

  /** Says once that an effect reads an input no model here gives. */
  private reportInputs(program: EffectProgram): void {
    if (this.inputsReported.has(program.key)) return;
    this.inputsReported.add(program.key);
    const missing =
      program.kind === "transition"
        ? "an AI input"
        : program.aiInputs?.filter((input) => input !== "personMask").join(", ");
    this.onEffectError?.(
      program.key,
      `${program.name} (${program.key}) cannot run: it reads ${missing}, which is not available`,
    );
  }

  private readonly inputsReported = new Set<string>();

  /**
   * Runs a clip's pack effects: draws the clip as it sits in the frame (keyed and graded) into the
   * `placed` picture and runs the effects over it. The result, or null when there are none (or no
   * memory for them), in which case the clip is drawn as before.
   */
  private runClipEffects(target: THREE.WebGLRenderTarget, draw: LayerDraw): THREE.Texture | null {
    if (!draw.transform.effects?.length) return null;
    const steps = this.packSteps(draw);
    if (steps.length === 0) return null;
    const placed = this.placedTarget();
    if (!placed) return null;
    const r = this.renderer;
    r.setRenderTarget(placed);
    r.setClearColor(new THREE.Color(0, 0, 0), 0);
    r.clear(true, false, false);
    const u = this.normal.uniforms;
    this.setMapping(u, target, draw);
    bindColor(this.grades, u, draw.transform, draw.seed ?? 0);
    // Only the key and the colour: the masks, matte and opacity come after the effects.
    (u["uMaskOn"] as THREE.IUniform).value = 0;
    (u["uCoverOn"] as THREE.IUniform).value = 0;
    (u["uOpacity"] as THREE.IUniform).value = 1;
    (u["uMatte"] as THREE.IUniform).value = 0;
    (u["uProcessed"] as THREE.IUniform).value = 0;
    this.normal.run(r, placed);
    return this.effects.run(steps, placed.texture, this.size);
  }

  /** The picture a clip is placed in for its effects; null past the memory ceiling. */
  private placedTarget(): THREE.WebGLRenderTarget | null {
    if (this.placed) return this.placed;
    const { width, height } = this.size;
    if (!this.budget.reserve(`${this.name}placed`, halfFloatTargetBytes(width, height))) {
      this.refused++;
      return null;
    }
    this.placed = makeTarget(width, height);
    return this.placed;
  }

  private releasePlaced(): void {
    this.placed?.dispose();
    this.placed = null;
    this.budget.release(`${this.name}placed`);
  }

  /**
   * An adjustment layer: builtin.color and its pack effects run over the composite so far, and
   * the result is mixed in by its opacity into the second target, and the two swap.
   */
  private drawAdjustment(draw: LayerDraw): void {
    const t = draw.transform;
    const output = this.output;
    if (!output || t.opacity <= 0) return;
    const steps: EffectStep[] = [];
    const color = this.effects.program(BUILTIN_COLOR_KEY);
    if (color && colorIsOn(this.grades, t))
      steps.push({
        program: color,
        params: {},
        host: { frame: 0, time: 0, width: this.size.width, height: this.size.height, seed: 0 },
        bind: (u) => bindColor(this.grades, u, t, draw.seed ?? 0),
      });
    // builtin.color leads the adjust slot; the pack effects follow in slot order.
    const ordered = bySlot([
      ...steps.map((step) => ({ ...step, slot: step.program.slot })),
      ...this.packSteps(draw).map((step) => ({ ...step, slot: step.program.slot })),
    ]);
    if (ordered.length === 0) return;
    const result = this.effects.run(ordered, output.texture, this.size);
    if (!result) return;
    const spare = this.spareTarget();
    if (!spare) return;
    const u = this.mix.uniforms;
    (u["tBackdrop"] as THREE.IUniform).value = output.texture;
    (u["tImage"] as THREE.IUniform).value = result;
    (u["uOpacity"] as THREE.IUniform).value = t.opacity;
    this.mix.run(this.renderer, spare);
    this.spare = output;
    this.output = spare;
  }

  private setMapping(
    u: Record<string, THREE.IUniform>,
    target: THREE.WebGLRenderTarget,
    draw: LayerDraw,
  ): void {
    const { layer, transform: t } = draw;
    const box = draw.group?.box ?? this.boxes.get(layer) ?? [1, 1];
    (u["tLayer"] as THREE.IUniform).value = target.texture;
    (u["uSize"]?.value as THREE.Vector2).set(this.size.width, this.size.height);
    const own = layerFromFrame(t, this.size.width, this.size.height);
    (u["uLayerFromFrame"]?.value as THREE.Matrix3).set(...own);
    const samples = draw.motion
      ? sampleMatrices(draw.motion, this.size.width, this.size.height, t)
      : [own];
    // Compounds (S7.2): the boxes of the compounds it is inlined from (an isolated compound's
    // picture is clipped by its own and its outer ones).
    const clip = layerClip(t, draw.motion, this.size.width, this.size.height, this.planeSkip);
    (u["uPlanePerSample"] as THREE.IUniform).value = clip.perSample ? 1 : 0;
    setPlanes(u, clip.planes);
    (u["uSamples"] as THREE.IUniform).value = samples.length;
    const slots = u["uSampleFromFrame"]?.value as THREE.Matrix3[];
    samples.forEach((m, i) => slots[i]?.set(...m));
    (u["uOpacity"] as THREE.IUniform).value = t.opacity;
    (u["uBox"]?.value as THREE.Vector2).set(box[0], box[1]);
    (u["uCrop"]?.value as THREE.Vector4).set(t.cropLeft, t.cropTop, t.cropRight, t.cropBottom);
    applyMatte(
      u,
      t.key,
      t.mask,
      this.maskTextFor === draw ? (this.maskText?.texture ?? null) : null,
    );
    const cover = this.boundCover?.draw === draw ? this.boundCover.texture : null;
    (u["uCoverOn"] as THREE.IUniform).value = cover ? 1 : 0;
    (u["tCover"] as THREE.IUniform).value = cover;
  }

  /** Works out `draw`'s coverage (several masks, a track matte) for `setMapping` to bind. */
  private bindCover(draw: LayerDraw, level: number): void {
    const texture = this.coverFor(draw, level);
    this.boundCover = texture ? { draw, texture } : null;
  }

  /**
   * A clip's coverage in the frame (S7.5, decision 0042): its several masks combined in order,
   * times its track matte. Null when it has neither, or when no target can hold it (then the
   * clip draws without them, as a missing matte leaves a clip unmatted).
   */
  private coverFor(draw: LayerDraw, level: number): THREE.Texture | null {
    const masks = draw.transform.masks ?? [];
    const matte = draw.matte;
    if (masks.length === 0 && !matte) return null;
    const targets = level < MATTE_LEVELS ? this.coverTargets(level) : null;
    if (!targets) return null;
    // The source first: it may use the deeper levels and the text mask's picture.
    const source = matte ? this.drawSource(matte.source, targets[2], level + 1) : false;
    let current: THREE.WebGLRenderTarget | null = null;
    const next = () => (current === targets[0] ? targets[1] : targets[0]);
    const box = this.boxes.get(draw.layer) ?? [1, 1];
    const r = this.renderer;
    for (const [i, use] of masks.entries()) {
      const u = this.coverMask.uniforms;
      let words: THREE.Texture | null = null;
      if (use.values.shape === "text") {
        const target = this.maskTextTarget();
        const placed = target && textMaskDraw(use.values, draw.transform, box, this.size);
        const picture = placed && this.texts.draw(placed.text, 0, placed.transform, this.size);
        if (target && picture) {
          (this.copy.uniforms["tImage"] as THREE.IUniform).value = picture.texture;
          this.copy.run(r, target);
          words = target.texture;
        } else if (target) {
          r.setRenderTarget(target);
          r.setClearColor(new THREE.Color(0, 0, 0), 0);
          r.clear(true, false, false);
          words = target.texture;
        }
        this.maskTextFor = null;
      }
      applyMatte(u, null, use.values, words);
      (u["uLayerFromFrame"]?.value as THREE.Matrix3).set(
        ...layerFromFrame(draw.transform, this.size.width, this.size.height),
      );
      (u["uSize"]?.value as THREE.Vector2).set(this.size.width, this.size.height);
      (u["uBox"]?.value as THREE.Vector2).set(box[0], box[1]);
      (u["tPrev"] as THREE.IUniform).value = current?.texture ?? null;
      (u["uHasPrev"] as THREE.IUniform).value = current ? 1 : 0;
      // The first mask's mode is ignored: coverage starts at 0.
      (u["uMode"] as THREE.IUniform).value =
        i === 0 ? 0 : use.mode === "subtract" ? 1 : use.mode === "intersect" ? 2 : 0;
      const out = next();
      this.coverMask.run(r, out);
      current = out;
    }
    if (matte && source) {
      const u = this.coverMatte.uniforms;
      (u["tPrev"] as THREE.IUniform).value = current?.texture ?? null;
      (u["uHasPrev"] as THREE.IUniform).value = current ? 1 : 0;
      (u["tSource"] as THREE.IUniform).value = targets[2].texture;
      (u["uLuma"] as THREE.IUniform).value = matte.channel === "luma" ? 1 : 0;
      (u["uInvert"] as THREE.IUniform).value = matte.invert ? 1 : 0;
      const out = next();
      this.coverMatte.run(r, out);
      current = out;
    }
    return current?.texture ?? null;
  }

  /**
   * A matte's source drawn whole into `into` at its own chain, key, grade, effects, masks and
   * matte, without its opacity or blend (decision 0042). False when it cannot be drawn now (its
   * picture is not there, or no memory): the clip it mattes is then unmatted.
   */
  private drawSource(source: LayerDraw, into: THREE.WebGLRenderTarget, level: number): boolean {
    if (!this.drawMade(source)) return false;
    if (source.text || source.shape) {
      // A text or shape source: its ink placed in the frame (its own masks and effects are not applied).
      const picture = this.inkPicture(source);
      if (!picture) return false;
      (this.copy.uniforms["tImage"] as THREE.IUniform).value = picture.texture;
      this.copy.run(this.renderer, into);
      return true;
    }
    if (!this.layers.has(source.layer)) return false;
    return this.drawWhole(source, into, level, true);
  }

  /** The coverage targets of a matte level, made on first use; null past the memory ceiling. */
  private coverTargets(
    level: number,
  ): [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget, THREE.WebGLRenderTarget] | null {
    const existing = this.covers[level];
    if (existing) return existing;
    const { width, height } = this.size;
    if (
      !this.budget.reserve(`${this.name}cover ${level}`, 3 * halfFloatTargetBytes(width, height))
    ) {
      this.refused++;
      return null;
    }
    const made: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget, THREE.WebGLRenderTarget] = [
      makeTarget(width, height),
      makeTarget(width, height),
      makeTarget(width, height),
    ];
    this.covers[level] = made;
    return made;
  }

  private releaseCovers(): void {
    this.covers.forEach((targets, level) => {
      if (!targets) return;
      for (const target of targets) target.dispose();
      this.budget.release(`${this.name}cover ${level}`);
    });
    this.covers.length = 0;
    this.boundCover = null;
  }

  /**
   * A text mask (version 18): its words drawn where the mask sits in the frame, copied into a
   * picture of their own (the text runtime reuses its picture for the next text). Bound by
   * `setMapping` for this draw; transparent while the words' fonts load.
   */
  private prepareMask(draw: LayerDraw): void {
    this.maskTextFor = null;
    const mask = draw.transform.mask;
    if (mask?.shape !== "text") return;
    const target = this.maskTextTarget();
    if (!target) return;
    const box = draw.group?.box ?? this.boxes.get(draw.layer) ?? [1, 1];
    const placed = textMaskDraw(mask, draw.transform, box, this.size);
    const picture = placed && this.texts.draw(placed.text, 0, placed.transform, this.size);
    const r = this.renderer;
    if (picture) {
      (this.copy.uniforms["tImage"] as THREE.IUniform).value = picture.texture;
      this.copy.run(r, target);
    } else {
      r.setRenderTarget(target);
      r.setClearColor(new THREE.Color(0, 0, 0), 0);
      r.clear(true, false, false);
    }
    this.maskTextFor = draw;
  }

  private maskTextTarget(): THREE.WebGLRenderTarget | null {
    if (this.maskText) return this.maskText;
    const { width, height } = this.size;
    if (!this.budget.reserve(`${this.name}mask text`, halfFloatTargetBytes(width, height))) {
      this.refused++;
      return null;
    }
    this.maskText = makeTarget(width, height);
    return this.maskText;
  }

  private releaseMaskText(): void {
    this.maskText?.dispose();
    this.maskText = null;
    this.maskTextFor = null;
    this.budget.release(`${this.name}mask text`);
  }

  /** Fills the composite with the background picture covering the frame, over the colour. */
  private drawBackgroundImage(): void {
    const file = this.background.image?.file;
    const picture = file ? this.backgroundImages.get(file) : null;
    if (!picture || !this.output) return;
    const u = this.backgroundImage.uniforms;
    (u["tImage"] as THREE.IUniform).value = picture.texture;
    const [sx, sy] = coverScale(this.size, picture.size);
    (u["uScale"]?.value as THREE.Vector2).set(sx, sy);
    const [red, green, blue] = hexColor(this.background.color);
    (u["uColor"]?.value as THREE.Vector3).set(red, green, blue);
    this.backgroundImage.run(this.renderer, this.output);
  }

  /** The second composite target; null (draw as normal) past the memory ceiling. */
  private spareTarget(): THREE.WebGLRenderTarget | null {
    if (this.spare) return this.spare;
    const { width, height } = this.size;
    // Inside an isolated compound the spare is its level's second intermediate (S7.2).
    const depth = this.groupDepth;
    const key = depth < 0 ? `${this.name}composite 2` : `${this.name}compound ${depth} 2`;
    if (!this.budget.reserve(key, halfFloatTargetBytes(width, height))) {
      this.refused++;
      return null;
    }
    this.spare = makeTarget(width, height);
    return this.spare;
  }

  private releaseSpare(): void {
    this.spare?.dispose();
    this.spare = null;
    this.budget.release(`${this.name}composite 2`);
  }

  /** Fills the composite with `layer`'s picture, magnified to cover the frame and blurred. */
  private drawBlurredFill(layer: number): void {
    const target = this.layers.get(layer);
    const output = this.output;
    if (!target || !output) return;
    const plan = blurPlan(this.size.width, this.size.height, this.background.blur);
    if (
      !this.blurTargets ||
      this.blurTargets[0].width !== plan.width ||
      this.blurTargets[0].height !== plan.height
    ) {
      this.releaseBlur();
      if (
        !this.budget.reserve(`${this.name}blur`, 2 * halfFloatTargetBytes(plan.width, plan.height))
      )
        return;
      this.blurTargets = [makeTarget(plan.width, plan.height), makeTarget(plan.width, plan.height)];
    }
    const [a, b] = this.blurTargets;
    const r = this.renderer;
    const fill = this.blurFill.uniforms;
    (fill["tLayer"] as THREE.IUniform).value = target.texture;
    (fill["uSmall"]?.value as THREE.Vector2).set(plan.width, plan.height);
    const box = this.boxes.get(layer) ?? [1, 1];
    (fill["uZoom"] as THREE.IUniform).value = fillZoom(box);
    (fill["uBox"]?.value as THREE.Vector2).set(box[0], box[1]);
    this.blurFill.run(r, a);
    const u = this.blur.uniforms;
    const weights = u["uWeights"]?.value as number[];
    weights.fill(0);
    plan.weights.forEach((w, i) => (weights[i] = w));
    (u["uRadius"] as THREE.IUniform).value = plan.weights.length - 1;
    (u["tImage"] as THREE.IUniform).value = a.texture;
    (u["uStep"]?.value as THREE.Vector2).set(1, 0);
    this.blur.run(r, b);
    (u["tImage"] as THREE.IUniform).value = b.texture;
    (u["uStep"]?.value as THREE.Vector2).set(0, 1);
    this.blur.run(r, a);
    (this.copy.uniforms["tImage"] as THREE.IUniform).value = a.texture;
    this.copy.run(r, output);
  }

  private releaseBlur(): void {
    if (!this.blurTargets) return;
    for (const target of this.blurTargets) target.dispose();
    this.blurTargets = null;
    this.budget.release(`${this.name}blur`);
  }

  /**
   * The composite's pixels as 8-bit RGBA, rows bottom first (GL order). Preview and export both
   * read through here for the parity test.
   */
  readPixels(): Uint8Array | null {
    if (!this.output) return null;
    const { width, height } = this.size;
    const target = makeTarget(width, height, true);
    try {
      (this.copy.uniforms["tImage"] as THREE.IUniform).value = this.output.texture;
      this.copy.run(this.renderer, target);
      const pixels = new Uint8Array(width * height * 4);
      this.renderer.readRenderTargetPixels(target, 0, 0, width, height, pixels);
      return pixels;
    } finally {
      target.dispose();
    }
  }

  dispose(): void {
    for (const layer of [...this.layers.keys()]) this.releaseLayer(layer);
    this.output?.dispose();
    this.budget.release(`${this.name}composite`);
    this.releaseSpare();
    this.releaseBlur();
    this.releasePlaced();
    this.releaseSides();
    this.releaseMaskText();
    this.releaseTextBlur();
    this.releaseCovers();
    this.releaseGroups();
    this.releasePersons();
    this.persons.dispose();
    this.backgroundImages.dispose();
    this.effects.dispose();
    this.stickers.dispose();
    this.ownImages?.dispose();
    this.texts.dispose();
    this.shapes.dispose();
    this.disposed = true;
    this.scripted?.dispose();
    this.grades.dispose();
    for (const pass of [
      this.normal,
      this.blended,
      this.blurFill,
      this.blur,
      this.copy,
      this.pick,
      this.mix,
      this.backgroundImage,
      this.coverMask,
      this.coverMatte,
      this.sum,
      this.full?.normal,
      this.full?.blended,
    ])
      pass?.dispose();
  }
}

/**
 * A small cache of recently composited exact frames, for scrubbing back and forth. Entries are
 * 8-bit at half the working size: they stand in while dragging, and a resting playhead always
 * gets a full exact render.
 */
export class FrameCache {
  private readonly entries = new Map<number, THREE.WebGLRenderTarget>();
  private readonly order: LruKeys<number>;
  private readonly copy = new Pass(COPY, { tImage: { value: null } });
  private size: Size = { width: 2, height: 2 };
  hits = 0;

  constructor(
    private readonly renderer: THREE.WebGLRenderer,
    private readonly budget: MemoryBudget,
    /** Entries kept (the device's budget, decision 0022). */
    entries = FRAME_CACHE_ENTRIES,
  ) {
    this.order = new LruKeys<number>(entries);
  }

  /** Sets the working size; drops every entry. */
  resize(working: Size): void {
    this.clear();
    this.size = {
      width: Math.max(2, Math.round(working.width / 2)),
      height: Math.max(2, Math.round(working.height / 2)),
    };
  }

  get(key: number): THREE.Texture | null {
    const entry = this.entries.get(key);
    if (!entry) return null;
    this.order.touch(key);
    this.hits++;
    return entry.texture;
  }

  /** Stores a copy of `image` under `key`. Does nothing past the memory ceiling. */
  store(key: number, image: THREE.Texture): void {
    let target = this.entries.get(key) ?? null;
    if (!target) {
      const bytes = this.size.width * this.size.height * 4;
      if (!this.budget.reserve(`cache ${key}`, bytes)) return;
      target = makeTarget(this.size.width, this.size.height, true);
      this.entries.set(key, target);
      const evicted = this.order.add(key);
      if (evicted !== null) this.drop(evicted);
    } else {
      this.order.touch(key);
    }
    (this.copy.uniforms["tImage"] as THREE.IUniform).value = image;
    this.copy.run(this.renderer, target);
  }

  clear(): void {
    for (const key of this.order.clear()) this.drop(key);
  }

  private drop(key: number): void {
    this.entries.get(key)?.dispose();
    this.entries.delete(key);
    this.budget.release(`cache ${key}`);
  }
}

/** Gives a program its clip planes (`insidePlanes`). */
function setPlanes(u: Record<string, THREE.IUniform>, all: readonly number[]): void {
  const planes = all.slice(0, 3 * MAX_CLIP_PLANES);
  (u["uPlanes"] as THREE.IUniform).value = planes.length / 3;
  const slots = u["uPlane"]?.value as THREE.Vector3[];
  for (let i = 0; i * 3 < planes.length; i++)
    slots[i]?.set(planes[i * 3] ?? 0, planes[i * 3 + 1] ?? 0, planes[i * 3 + 2] ?? 0);
}

/** `draws` without the draws in `drop` (also inside compounds). */
/** Every draw a composite makes: those of compounds, transitions' two clips and matte sources. */
export function everyDraw(draws: readonly LayerDraw[]): LayerDraw[] {
  return draws.flatMap((d) => [
    d,
    ...everyDraw([
      ...(d.group?.members ?? []),
      ...(d.transition ? [d.transition.from, d.transition.to] : []),
      ...(d.matte ? [d.matte.source] : []),
    ]),
  ]);
}

function withoutDraws(draws: readonly LayerDraw[], drop: ReadonlySet<LayerDraw>): LayerDraw[] {
  return draws
    .flatMap((d) => {
      // A transition with one clip missing shows the other.
      const sides = d.transition && [d.transition.from, d.transition.to];
      if (!sides?.some((side) => drop.has(side))) return drop.has(d) ? [] : [d];
      return sides.filter((side) => !drop.has(side));
    })
    .map((d) =>
      d.group ? { ...d, group: { ...d.group, members: withoutDraws(d.group.members, drop) } } : d,
    );
}

/**
 * Where a picture layer can change the frame (S7.1): its picture box, placed by each of its
 * matrices (one, or a motion blur's samples), in frame pixels, with a pixel or two to spare for
 * the edge's anti-aliasing. Crop only takes away, so the whole box is used.
 */
export function placedBounds(
  t: Transform,
  box: readonly [number, number],
  size: Size,
  motion: readonly Placement[] | undefined,
): PixelRect | null {
  const { width, height } = size;
  const matrices = motion
    ? placedMatrices(t, motion.slice(0, MAX_MOTION_SAMPLES), width, height)
    : [placedMatrix(t, width, height)];
  const hx = (box[0] * width) / 2;
  const hy = (box[1] * height) / 2;
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const m of matrices)
    for (const [x, y] of [
      [-hx, -hy],
      [hx, -hy],
      [hx, hy],
      [-hx, hy],
    ] as const) {
      const [fx, fy] = applyMatrix(m, x, y);
      if (!Number.isFinite(fx) || !Number.isFinite(fy)) return null;
      x0 = Math.min(x0, fx);
      y0 = Math.min(y0, fy);
      x1 = Math.max(x1, fx);
      y1 = Math.max(y1, fy);
    }
  return growRect([x0, y0, x1, y1], 2);
}

/** The largest scale a layer is shown at: its own, its compounds' and its cameras' together. */
function largestScale(t: Transform, motion?: readonly Placement[]): number {
  return Math.max(
    ...[t, ...(motion ?? [])].map(
      (p) => Math.max(Math.abs(p.scaleX), Math.abs(p.scaleY)) * nestScale(p.nest ?? t.nest),
    ),
  );
}

/**
 * The share of the frame's size a sticker's picture is kept at (S7.1): twice the largest size it
 * is shown at (its compounds and cameras included), rounded up to a power of two (so a small change of scale keeps the target), from
 * 1/32 to the whole frame. Shown at half size or more, it keeps the whole frame's size, as
 * before.
 */
export function footprintShare(t: Transform, motion?: readonly Placement[]): number {
  const shown = largestScale(t, motion);
  if (!(shown > 0)) return 1 / 32;
  return Math.min(1, Math.max(1 / 32, 2 ** Math.ceil(Math.log2(2 * shown))));
}
