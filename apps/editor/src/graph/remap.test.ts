// The graph editor's time remap (S9.6): source time in seconds, its speed in ×, beats inside it.
import { FLICKS_PER_SECOND as S, type Clip, type Key } from "@renderly/core";
import type { BeatAnalysis } from "@renderly/audio";
import { describe, expect, it } from "vitest";
import { beatsInClip } from "../audio/beats";
import { clipKeyTimes } from "../timeline/marks";
import { speedAt } from "./model";
import { graphProperties, REMAP_PROPERTY } from "./properties";

const key = (t: number, v: number, extra: Partial<Key> = {}): Key => ({
  t: t * S,
  v: v * S,
  ease: "linear",
  ...extra,
});
const clip = (keys: Key[]): Clip =>
  ({
    id: "c",
    media: "m",
    start: 0,
    duration: 4 * S,
    in: 0,
    speed: 1,
    enabled: true,
    components: [
      { type: "transform", keys: { opacity: [{ t: 0, v: 1, ease: "linear" }] } },
      { type: "remap", time: 0, keys: { time: keys } },
    ],
  }) as unknown as Clip;

describe("a time remap in the editor", () => {
  it("is the clip's first graph, in seconds of source and ×, kept inside the source", () => {
    const [first] = graphProperties(
      clip([key(0, 2), key(4, 4)]),
      { width: 1920, height: 1080 },
      20 * S,
    );
    expect(first).toMatchObject({
      id: REMAP_PROPERTY,
      unit: "s",
      speedUnit: "×",
      limits: [0, 20 * S - 1],
    });
    expect(speedAt(first?.keys ?? [], S, first?.scale ?? [])).toBeCloseTo(0.5, 9);
  });

  it("shows the speed of keys that repeat or go on past their end", () => {
    const at = (keys: Key[], t: number) => speedAt(keys, t * S, [1 / S]);
    expect(at([key(0, 0), key(1, 2, { after: "loop" })], 2.5)).toBeCloseTo(2, 3);
    expect(at([key(0, 0), key(1, 2, { after: "pingPong" })], 1.5)).toBeCloseTo(-2, 3);
    expect(at([key(0, 0), key(1, 2, { after: "continue" })], 3)).toBeCloseTo(2, 3);
    expect(at([key(0, 0), key(1, 2)], 3)).toBe(0);
  });

  it("marks only the keys on the clip, and the beats between what it shows", () => {
    const remapped = clip([key(-1, 0), key(1, 6), key(3, 2), key(5, 9)]);
    expect([...clipKeyTimes(remapped).keys()]).toEqual([0, S, 3 * S]);
    const beats = [0, 1, 2, 3, 4, 5, 6, 7].map((t) => ({ t: t * S, strength: 1 }));
    expect(beatsInClip(remapped, { beats } as unknown as BeatAnalysis).map((t) => t / S)).toEqual([
      2, 3, 4, 5, 6,
    ]);
  });
});
