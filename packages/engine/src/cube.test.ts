import { describe, expect, it } from "vitest";
import { parseCube } from "./cube";

/** An identity LUT of `size` in .cube text. */
function identity(size: number, header = ""): string {
  const lines = [`# made by a test`, `TITLE "Identity"`, header, `LUT_3D_SIZE ${size}`];
  for (let b = 0; b < size; b++)
    for (let g = 0; g < size; g++)
      for (let r = 0; r < size; r++)
        lines.push([r, g, b].map((v) => (v / (size - 1)).toFixed(6)).join(" "));
  return lines.join("\r\n");
}

describe("parseCube", () => {
  it("reads a 3D LUT, red fastest, with its title", () => {
    const result = parseCube(identity(3));
    if (!result.ok) throw new Error(result.reason);
    expect(result.title).toBe("Identity");
    expect(result.lut.size).toBe(3);
    // Entry (r 1, g 0, b 0) is the second; (0, 1, 0) the fourth; (0, 0, 1) the tenth.
    expect([...result.lut.data.subarray(3, 6)]).toEqual([0.5, 0, 0]);
    expect([...result.lut.data.subarray(9, 12)]).toEqual([0, 0.5, 0]);
    expect([...result.lut.data.subarray(27, 30)]).toEqual([0, 0, 0.5]);
  });

  it("refuses what it cannot use, with a reason", () => {
    expect(parseCube("LUT_1D_SIZE 1024\n0 0 0")).toMatchObject({ ok: false, reason: /1D/ });
    expect(parseCube("0 0 0")).toMatchObject({ ok: false, reason: /before LUT_3D_SIZE/ });
    expect(parseCube(identity(2).split("\r\n").slice(0, -1).join("\n"))).toMatchObject({
      ok: false,
      reason: /Expected 8 values, found 7/,
    });
    expect(parseCube(identity(2, "DOMAIN_MAX 2 2 2"))).toMatchObject({
      ok: false,
      reason: /domain/,
    });
    expect(parseCube("LUT_3D_SIZE 200")).toMatchObject({ ok: false });
    expect(parseCube("hello")).toMatchObject({ ok: false, reason: /not a 3D/ });
  });
});
