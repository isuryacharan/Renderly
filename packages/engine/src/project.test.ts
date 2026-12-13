import { IDENTITY_TRANSFORM, type SequenceGraph } from "@renderly/core";
import { describe, expect, it } from "vitest";
import { cutsFromGraph } from "./project";

const T = IDENTITY_TRANSFORM;

const graph: SequenceGraph = {
  sequence: "s",
  width: 1920,
  height: 1080,
  fps: [30, 1],
  background: { kind: "color", color: "#000000", blur: 0.5 },
  motionBlur: { shutter: 180, samples: 8 },
  duration: 300,
  skipped: [],
  layers: [
    {
      track: "v1",
      kind: "video",
      muted: true,
      clips: [
        { clip: "a", media: "m1", in: 10, out: 110, start: 0, duration: 100, transform: T },
        { clip: "b", media: "m2", in: 0, out: 50, start: 100, duration: 50, transform: T },
      ],
    },
    {
      track: "v2",
      kind: "video",
      muted: false,
      clips: [
        {
          clip: "c",
          media: "m1",
          in: 0,
          out: 20,
          start: 30,
          duration: 20,
          transform: { ...T, scaleX: 0.5, scaleY: 0.5 },
        },
      ],
    },
  ],
};

describe("cutsFromGraph", () => {
  it("makes one cut per clip with its layer, transform and the layer's mute", () => {
    const index = { m1: 0, m2: 1 } as Record<string, number>;
    expect(cutsFromGraph(graph, (m) => index[m] ?? null)).toEqual([
      { source: 0, media: "m1", in: 10, out: 110, start: 0, layer: 0, transform: T, muted: true },
      { source: 1, media: "m2", in: 0, out: 50, start: 100, layer: 0, transform: T, muted: true },
      {
        source: 0,
        media: "m1",
        in: 0,
        out: 20,
        start: 30,
        layer: 1,
        transform: { ...T, scaleX: 0.5, scaleY: 0.5 },
        muted: false,
      },
    ]);
  });

  it("draws images from their own file, never through a source (decision 0064)", () => {
    const [layer] = graph.layers;
    const [clip] = layer!.clips;
    const one = { ...graph, layers: [{ ...layer!, clips: [{ ...clip!, image: true as const }] }] };
    const asked: string[] = [];
    const cuts = cutsFromGraph(one, (m) => (asked.push(m), 0));
    expect(cuts).toEqual([
      expect.objectContaining({ source: -1, sticker: "media:m1", muted: true }),
    ]);
    expect(asked).toEqual([]);
  });

  it("leaves out clips whose media has no source", () => {
    const cuts = cutsFromGraph(graph, (m) => (m === "m1" ? 0 : null));
    expect(cuts.map((c) => c.start)).toEqual([0, 30]);
  });

  it("gives reversed clips their copy, and retimed ones the sequence's frame (S9.5)", () => {
    const [layer] = graph.layers;
    const [clip] = layer!.clips;
    const retime = { interpolation: "flow", shutter: 180 } as const;
    const one = {
      ...graph,
      layers: [{ ...layer!, clips: [{ ...clip!, reverse: 500, retime }] }],
    };
    const asked: unknown[] = [];
    const [cut] = cutsFromGraph(
      one,
      () => 0,
      (...range) => {
        asked.push(range);
        return { source: 4, start: 300 };
      },
    );
    // Source times 390 to 490 of the file; the copy begins at 300, so it counts down from 200.
    expect(asked).toEqual([["m1", 390, 490]]);
    expect(cut).toMatchObject({
      source: 0,
      reverse: 500,
      quick: { source: 4, reverse: 200 },
      retime: { ...retime, frame: 705_600_000 / 30 },
    });
    // Without a copy, and for export, which is never given one.
    expect(cutsFromGraph(one, () => 0)[0]).not.toHaveProperty("quick");
  });
});
