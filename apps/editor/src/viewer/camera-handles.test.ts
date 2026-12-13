import {
  applyMatrix,
  invertMatrix,
  layerMatrix,
  multiplyMatrices,
  translationMatrix,
  type Clip,
  type Mat3,
  type Sequence,
} from "@renderly/core";
import { describe, expect, it } from "vitest";
import { pannedPosition, viewfinderValues, type Viewfinder } from "./camera-handles";
import { motionPathOf, tangentHandles, tangentPayload } from "./motion-path";

const [W, H] = [1920, 1080];

/** What a viewfinder shows, as decision 0043 has it: T(centre) · K⁻¹. */
function view(v: Viewfinder): Mat3 {
  const k = layerMatrix(
    {
      x: v.position[0],
      y: v.position[1],
      scaleX: v.scale[0],
      scaleY: v.scale[1],
      rotation: v.rotation,
      anchorX: v.anchor[0],
      anchorY: v.anchor[1],
      flipX: false,
      flipY: false,
    },
    W,
    H,
  );
  return multiplyMatrices(translationMatrix(W / 2, H / 2), invertMatrix(k) as Mat3);
}

describe("the camera's handles", () => {
  it("pull the picture exactly as far as the hand goes, however the viewfinder is set", () => {
    const v: Viewfinder = {
      position: [0.12, -0.2],
      scale: [0.4, 0.7],
      rotation: 37,
      anchor: [0.1, 0.05],
    };
    const after = { ...v, position: pannedPosition(v, 60, -25, W, H) };
    for (const [x, y] of [
      [0, 0],
      [700, 300],
      [1900, 1000],
    ] as const) {
      const a = applyMatrix(view(v), x, y);
      const b = applyMatrix(view(after), x, y);
      expect(b[0] - a[0]).toBeCloseTo(60, 6);
      expect(b[1] - a[1]).toBeCloseTo(-25, 6);
    }
  });

  it("read the viewfinder at the playhead, with its defaults filled in", () => {
    const clip = {
      components: [
        {
          type: "camera",
          rotation: 5,
          keys: {
            scale: [
              { t: 0, v: [1, 1], ease: "linear" },
              { t: 100, v: [0.5, 0.5], ease: "linear" },
            ],
          },
        },
      ],
    } as unknown as Clip;
    expect(viewfinderValues(clip, 50)).toEqual({
      position: [0, 0],
      scale: [0.75, 0.75],
      rotation: 5,
      anchor: [0, 0],
    });
  });
});

describe("a motion path under a camera", () => {
  it("is drawn, and its tangents dragged, through what is around the clip", () => {
    const clip = {
      id: "c",
      start: 0,
      duration: 705_600_000,
      components: [
        {
          type: "transform",
          keys: {
            position: [
              { t: 0, v: [0, 0], ease: "linear", pathOut: [0.1, 0] },
              { t: 352_800_000, v: [0.25, 0], ease: "linear" },
            ],
          },
        },
      ],
    };
    const sequence = {
      width: W,
      height: H,
      fps: [30, 1],
      tracks: [{ kind: "video", clips: [clip] }],
    } as unknown as Sequence;
    const picture = { x: 0, y: 0, width: W / 2, height: H / 2 };
    const at = (outer: Mat3 | null) => {
      const path = motionPathOf(sequence, "c", () => outer);
      const handle = path && tangentHandles(path, picture)[0];
      if (!handle) throw new Error("no path");
      return { path, handle };
    };
    expect(at(null).handle).toMatchObject({ key: { x: 480, y: 270 }, at: { x: 576, y: 270 } });
    // Twice as close, about the frame's top-left corner.
    const { path, handle } = at([2, 0, 0, 0, 2, 0, 0, 0, 1]);
    expect(handle).toMatchObject({ key: { x: 960, y: 540 }, at: { x: 1152, y: 540 } });
    // Put back where it is drawn, the tangent is the one stored.
    const payload = tangentPayload(path, handle.hit, handle.at, picture, true);
    expect(JSON.stringify(payload)).toContain("[0.1,0]");
  });
});
