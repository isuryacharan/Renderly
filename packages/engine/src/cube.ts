// `.cube` colour lookup tables (the text format of the published "Cube LUT Specification" 1.0):
// a header, then size³ lines of "r g b", red changing fastest. Only 3D LUTs
// are read; 1D LUTs and shaper sections are refused with a reason. Pure.

import type { LutData } from "./grade-shader";

export type CubeResult =
  { ok: true; lut: LutData; title: string | null } | { ok: false; reason: string };

/** Largest size accepted (65³ is the usual maximum). */
export const MAX_CUBE_SIZE = 65;

export function parseCube(text: string): CubeResult {
  let size = 0;
  let title: string | null = null;
  let domainMin = [0, 0, 0];
  let domainMax = [1, 1, 1];
  let data: Float32Array | null = null;
  let count = 0;
  const lines = text.split(/\r?\n/);
  for (let n = 0; n < lines.length; n++) {
    const line = (lines[n] ?? "").trim();
    if (line === "" || line.startsWith("#")) continue;
    const words = line.split(/\s+/);
    const keyword = (words[0] ?? "").toUpperCase();
    const where = `line ${n + 1}`;
    if (keyword === "TITLE") {
      const match = /"(.*)"/.exec(line);
      title = match?.[1] ?? words.slice(1).join(" ");
    } else if (keyword === "LUT_3D_SIZE") {
      size = Number(words[1]);
      if (!Number.isInteger(size) || size < 2 || size > MAX_CUBE_SIZE)
        return { ok: false, reason: `${where}: a 3D size from 2 to ${MAX_CUBE_SIZE} is needed` };
      data = new Float32Array(size ** 3 * 3);
    } else if (keyword === "LUT_1D_SIZE" || keyword === "LUT_1D_INPUT_RANGE") {
      return { ok: false, reason: "1D LUTs are not supported; use a 3D LUT" };
    } else if (keyword === "DOMAIN_MIN" || keyword === "DOMAIN_MAX") {
      const values = words.slice(1, 4).map(Number);
      if (values.length !== 3 || values.some((v) => !Number.isFinite(v)))
        return { ok: false, reason: `${where}: ${keyword} needs three numbers` };
      if (keyword === "DOMAIN_MIN") domainMin = values;
      else domainMax = values;
    } else if (keyword === "LUT_3D_INPUT_RANGE") {
      const lo = Number(words[1]);
      const hi = Number(words[2]);
      if (!Number.isFinite(lo) || !Number.isFinite(hi))
        return { ok: false, reason: `${where}: LUT_3D_INPUT_RANGE needs two numbers` };
      domainMin = [lo, lo, lo];
      domainMax = [hi, hi, hi];
    } else if (/^[-+.\d]/.test(keyword)) {
      if (!data) return { ok: false, reason: `${where}: values before LUT_3D_SIZE` };
      const values = words.slice(0, 3).map(Number);
      if (values.length !== 3 || values.some((v) => !Number.isFinite(v)))
        return { ok: false, reason: `${where}: a line needs three numbers` };
      if (count >= size ** 3) return { ok: false, reason: `${where}: more values than ${size}³` };
      data.set(values, count * 3);
      count++;
    }
    // Other keywords (from other tools) are ignored, as the format allows.
  }
  if (!data) return { ok: false, reason: "No LUT_3D_SIZE: this is not a 3D .cube LUT" };
  if (count !== size ** 3)
    return { ok: false, reason: `Expected ${size ** 3} values, found ${count}` };
  if (domainMin.some((v) => v !== 0) || domainMax.some((v) => v !== 1))
    return { ok: false, reason: "Only LUTs over the domain 0 to 1 are supported" };
  return { ok: true, lut: { size, data }, title };
}
