// Many layers (S7.1): the part of the frame a plain picture layer can change, and the size a
// sticker's picture is kept at.

import { describe, expect, test } from "vitest";
import { footprintShare, placedBounds } from "./compositor";
import { growRect, unionRect } from "./gpu";
import { layerCoordinate } from "./reference";
import { IDENTITY, type Transform } from "./timeline";

const SIZE = { width: 320, height: 180 };

/** Every pixel centre the reference finds inside the layer's picture box. */
function covered(t: Transform, box: [number, number]): [number, number][] {
  const out: [number, number][] = [];
  for (let y = 0; y < SIZE.height; y++)
    for (let x = 0; x < SIZE.width; x++)
      if (layerCoordinate(t, SIZE.width, SIZE.height, x + 0.5, y + 0.5, box)) out.push([x, y]);
  return out;
}

describe("placed bounds", () => {
  const cases: [string, Partial<Transform>, [number, number]][] = [
    ["the whole frame", {}, [1, 1]],
    [
      "small, moved and turned",
      { x: 0.3, y: -0.2, scaleX: 0.2, scaleY: 0.3, rotation: 37 },
      [1, 1],
    ],
    [
      "letterboxed, flipped, anchored",
      { scaleX: 0.5, scaleY: 0.5, anchorX: 0.3, flipX: true },
      [0.6, 1],
    ],
    ["off the frame", { x: 2, scaleX: 0.1, scaleY: 0.1 }, [1, 1]],
  ];
  for (const [name, more, box] of cases)
    test(`hold every pixel the picture covers: ${name}`, () => {
      const t = { ...IDENTITY, ...more };
      const bounds = placedBounds(t, box, SIZE, undefined)!;
      const inside = covered(t, box);
      for (const [x, y] of inside) {
        expect(x + 1).toBeGreaterThan(bounds[0]);
        expect(x).toBeLessThan(bounds[2]);
        expect(y + 1).toBeGreaterThan(bounds[1]);
        expect(y).toBeLessThan(bounds[3]);
      }
      // And they are tight: no more than the box's corners and the margin.
      if (inside.length > 0) {
        const xs = inside.map(([x]) => x);
        const ys = inside.map(([, y]) => y);
        expect(Math.min(...xs) - bounds[0]).toBeLessThan(4);
        expect(bounds[2] - Math.max(...xs)).toBeLessThan(5);
        expect(Math.min(...ys) - bounds[1]).toBeLessThan(4);
        expect(bounds[3] - Math.max(...ys)).toBeLessThan(5);
      }
    });

  test("with motion blur: the union of every sample's placement", () => {
    const t = { ...IDENTITY, scaleX: 0.1, scaleY: 0.1 };
    const motion = [-0.2, 0, 0.2].map((x) => ({ ...t, x }));
    const bounds = placedBounds(t, [1, 1], SIZE, motion)!;
    const one = (x: number) => placedBounds({ ...t, x }, [1, 1], SIZE, undefined);
    expect(bounds).toEqual(unionRect(one(-0.2), one(0.2)));
  });
});

describe("sticker picture size", () => {
  test("twice the shown size as a power of two, from 1/32 to the whole frame", () => {
    const at = (scaleX: number, scaleY = scaleX) => footprintShare({ ...IDENTITY, scaleX, scaleY });
    expect(at(1)).toBe(1);
    expect(at(0.5)).toBe(1);
    expect(at(0.3)).toBe(1);
    expect(at(0.25)).toBe(0.5);
    expect(at(0.07)).toBe(0.25);
    expect(at(0.07, 0.4)).toBe(1);
    expect(at(-0.1)).toBe(0.25);
    expect(at(0.001)).toBe(1 / 32);
    expect(at(0)).toBe(1 / 32);
    expect(at(3)).toBe(1);
  });

  test("the largest of a motion blur's samples", () => {
    const t = { ...IDENTITY, scaleX: 0.05, scaleY: 0.05 };
    expect(footprintShare(t, [t, { ...t, scaleX: 0.2, scaleY: 0.2 }])).toBe(0.5);
  });
});

test("rectangles grow and join", () => {
  expect(growRect([1, 2, 3, 4], 2)).toEqual([-1, 0, 5, 6]);
  expect(unionRect(null, [1, 2, 3, 4])).toEqual([1, 2, 3, 4]);
  expect(unionRect([0, 5, 2, 6], [1, 2, 3, 4])).toEqual([0, 2, 3, 6]);
});
