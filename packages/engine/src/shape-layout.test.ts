// A shape's tree as paints: which sources a paint covers, where it lands, in what order, and that
// what is kept between frames never shows.

import {
  IDENTITY_TRANSFORM,
  ShapeTree,
  type GraphShape,
  type ShapeNodeInput,
} from "@renderly/core";
import { describe, expect, it } from "vitest";
import { shapeBounds, shapeSceneAt } from "./shape-layout";
import type { ShapeScene } from "./shape-scene";
import { toTransform } from "./timeline";

const id = (name: string) => name.padEnd(16, "0");
const SIZE = { width: 192, height: 108 };
const tree = (root: string[], nodes: Record<string, ShapeNodeInput>) =>
  ShapeTree.parse({
    root: root.map(id),
    nodes: Object.fromEntries(
      Object.entries(nodes).map(([k, n]) => [
        id(k),
        n.kind === "group" ? { ...n, children: (n.children ?? []).map(id) } : n,
      ]),
    ),
  });
const scene = (shape: GraphShape, transform = {}, t = 0) =>
  shapeSceneAt(shape, t, toTransform({ ...IDENTITY_TRANSFORM, ...transform }), SIZE);
const rects = (s: ShapeScene) => s.paints.map((p) => [...p.rect]);

describe("shape scenes", () => {
  it("place style units from the frame's centre, 1080 to its shorter side", () => {
    const s = tree(["r", "f"], {
      r: { kind: "rectangle", position: [100, 0], size: [200, 100] },
      f: { kind: "fill", color: "#ff0000" },
    });
    expect(rects(scene(s))).toEqual([[96, 49, 116, 59]]);
    // Moved by a tenth of the frame and twice as large about its own origin.
    expect(rects(scene(s, { x: 0.1, scaleX: 2, scaleY: 2 }))).toEqual([[115, 44, 156, 64]]);
  });

  it("paint what comes before in the group, groups included, and draw the top last", () => {
    const s = tree(["f", "g", "r", "h"], {
      f: { kind: "fill", color: "#0000ff" },
      g: { kind: "group", children: ["e", "k"], position: [-400, 0], opacity: 0.5 },
      e: { kind: "ellipse", size: [200, 200] },
      k: { kind: "fill", color: "#00ff00", opacity: 0.5 },
      r: { kind: "rectangle", position: [400, 0], size: [200, 200] },
      h: { kind: "fill", color: "#ff0000" },
    });
    const { paints } = scene(s);
    // Nothing is before the first fill. The last one covers the ellipse and the rectangle, and
    // lies under the group's own.
    expect(paints.map((p) => p.color.slice(0, 3))).toEqual([
      [1, 0, 0],
      [0, 1, 0],
    ]);
    expect([...(paints[0]?.rect ?? [])]).toEqual([46, 44, 146, 64]);
    expect([...(paints[1]?.rect ?? [])]).toEqual([46, 44, 66, 64]);
    expect(paints[1]?.opacity).toBe(0.25);
    expect(paints[0]?.opacity).toBe(1);
  });

  it("leave out what is off, see-through, thin or empty", () => {
    const base = { r: { kind: "rectangle" }, f: { kind: "fill" } } as const;
    const off = (nodes: Record<string, ShapeNodeInput>) =>
      scene(tree(["r", "f"], { ...base, ...nodes })).paints.length;
    expect(off({})).toBe(1);
    expect(off({ r: { kind: "rectangle", enabled: false } })).toBe(0);
    expect(off({ f: { kind: "fill", enabled: false } })).toBe(0);
    expect(off({ f: { kind: "fill", opacity: 0 } })).toBe(0);
    expect(off({ f: { kind: "stroke", width: 0 } })).toBe(0);
    expect(off({ r: { kind: "rectangle", size: [0, 0] } })).toBe(0);
    expect(off({ r: { kind: "path" } })).toBe(0);
    expect(off({ r: { kind: "group", scale: [0, 0] } })).toBe(0);
    expect(rects(scene(tree(["r", "f"], base), { scaleX: 0, scaleY: 0 }))).toEqual([]);
  });

  it("have a box around what they paint, strokes included", () => {
    const s = tree(["g"], {
      g: { kind: "group", children: ["r", "s"], position: [100, 0] },
      r: { kind: "rectangle", size: [200, 100] },
      s: { kind: "stroke", width: 20 },
    });
    expect(shapeBounds(s, 0)).toEqual([-10, -60, 210, 60]);
    expect(shapeBounds(tree(["r"], { r: { kind: "rectangle" } }), 0)).toBeNull();
  });

  it("make a stroke in its group's space, so the group's scale stretches it", () => {
    const s = tree(["g"], {
      g: { kind: "group", children: ["r", "s"], scale: [2, 1] },
      r: { kind: "rectangle", size: [200, 200] },
      s: { kind: "stroke", width: 40, join: "miter" },
    });
    // 200 wide plus half a stroke each side, doubled across: 480 × 240 units.
    expect(rects(scene(s))).toEqual([[72, 42, 120, 66]]);
  });

  it("are the same whatever was drawn before", () => {
    const make = (): GraphShape => ({
      ...tree(["p", "s", "f"], {
        p: { kind: "polystar" },
        s: { kind: "stroke", width: 10, dashes: [30, 20] },
        f: { kind: "fill", paint: "radial" },
      }),
      keys: {
        [`nodes.${id("s")}.dashOffset`]: [
          { t: 0, v: 0, ease: "linear" },
          { t: 100, v: 50, ease: "linear" },
        ],
      },
    });
    const looks = [
      [{}, 0],
      [{ scaleX: 3, scaleY: 3 }, 10],
      [{ rotation: 20 }, 60],
      [{ scaleX: 0.2, scaleY: 0.2 }, 60],
      [{}, 100],
    ] as const;
    const played = make();
    for (const [transform, t] of [...looks, ...[...looks].reverse()])
      expect(scene(played, transform, t)).toEqual(scene(make(), transform, t));
  });
});
