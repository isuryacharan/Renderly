// `builtin.color` (S3.2): the M2 colour tools (the `lut` and `adjust` components, grade-shader.ts)
// as an item of the pack runtime, shipped with the app. It is the clip stack's filter and adjust
// slots: the LUT, then the fourteen adjust stages, in one pass (sharpening comes before the LUT,
// as in S2.6, so the two cannot be split into separate items without changing pictures).
//
// Its values stay where projects have always kept them, in the `adjust` and `lut` components; no
// stored project changes. Unlike a third-party pack it reads uniforms the host works out once per
// grade (the white-balance matrix, the tone curve, the 3D LUT), bound by `bindColor`.
//
// It runs two ways, from the same GLSL (GRADE_GLSL) and the same binding:
// - as a runtime pass over a whole picture: an adjustment layer grades everything below it;
// - fused into a clip's sampling by the compositor (compositor.ts, MAPPING), where it is always
//   the first item of the stack: the grade then works on each output pixel's sample of the clip,
//   with grain on the output pixel, exactly as before the move, so golden frames are unchanged.

import type { LayerTransform } from "@renderly/core";
import type * as THREE from "three";
import { builtinPassSource, type EffectProgram } from "./effect-program";
import { GRADE_GLSL, gradeUniforms, type GradeTextures } from "./grade-shader";
import { isNoGrade } from "./grade";

export const BUILTIN_COLOR_KEY = "builtin.color/color@1.0.0";

/** The pass: everything below graded (the adjustment layer's pass before S3.2, unchanged). */
const MAIN = /* glsl */ `
void main() {
  vec4 b = sharpenedAt(u_source, v_uv);
  vec4 plain = texture(u_source, v_uv);
  if (b.a <= 0.0) {
    o_color = plain;
    return;
  }
  vec3 graded = gradeColor(b.rgb / b.a, vec2(v_uv.x, 1.0 - v_uv.y), u_resolution.x / u_resolution.y,
                           ivec2(gl_FragCoord.xy));
  o_color = vec4(graded * b.a, b.a);
}`;

const pass = builtinPassSource(GRADE_GLSL, MAIN);

export const BUILTIN_COLOR: EffectProgram = {
  key: BUILTIN_COLOR_KEY,
  kind: "effect",
  name: "Colour",
  slot: "adjust",
  params: [],
  targets: [],
  passes: [
    {
      file: "builtin.color/grade.frag",
      source: pass.source,
      authorStartLine: pass.authorStartLine,
      inputs: ["source"],
      target: "out",
      uniforms: {},
    },
  ],
  uniforms: {},
  bloom: 0,
  builtin: true,
};

/** The uniforms of its pass that the host works out (they are not pack uniforms). */
export const colorUniforms = gradeUniforms;

/** True when a transform's colour changes anything: its LUT is loaded and on, or any adjust value. */
export function colorIsOn(grades: GradeTextures, t: LayerTransform): boolean {
  return (t.lut !== "" && grades.hasLut(t.lut) && t.lutIntensity > 0) || !isNoGrade(t.grade);
}

/** Binds `t`'s colour (its LUT and adjust values) to a pass; `seed` moves the grain. */
export function bindColor(
  grades: GradeTextures,
  uniforms: Record<string, THREE.IUniform>,
  t: LayerTransform,
  seed: number,
): void {
  grades.apply(uniforms, t.grade, t.lut, t.lutIntensity, seed);
}
