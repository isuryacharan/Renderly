// Which masks a frame needs (S11.1, S11.2): shared between what reads them, and named by the
// source frame, whatever the clip's speed or direction.

import { FLICKS_PER_SECOND } from "@renderly/media";
import { describe, expect, it } from "vitest";
import type { LayerDraw } from "./compositor";
import { fileStart, givePersons, personNeeds, personNeedsAhead, pictured } from "./person-input";
import { IDENTITY, toTimeline, type Cut, type Run, type Transform } from "./timeline";

const s = (seconds: number) => Math.round(seconds * FLICKS_PER_SECOND);
const cutout = {
  background: "none" as const,
  color: "#ffffff",
  blur: 0.5,
  edge: 0,
  outlineWidth: 0,
  outlineColor: "#ffffff",
};
const CUT: Transform = { ...IDENTITY, cutout };
const compositor = {
  inputsOf: (t: Transform) => (t.cutout ? (["personMask"] as const).slice() : []),
};
const cut = (fields: Partial<Cut>): Cut => ({
  source: 0,
  media: "m1",
  in: 0,
  out: s(4),
  start: 0,
  transform: CUT,
  ...fields,
});
const runOf = (fields: Partial<Cut>) => toTimeline([cut(fields)]).runs[0] as Run;

describe("person needs", () => {
  it("name the frame in the file, forwards and backwards", () => {
    const frame = { time: s(1), duration: s(0.04) };
    expect(fileStart(runOf({}), frame)).toBe(s(1));
    expect(fileStart(runOf({ reverse: s(10) }), frame)).toBe(s(10) - s(1) - s(0.04));
  });

  it("say which part of the footage the picture shows", () => {
    const frame = { time: 0, duration: 1 };
    const footage = { width: 1920, height: 1080 };
    const square = { width: 1080, height: 1080 };
    expect(pictured(runOf({}), frame, footage, square)?.crop).toEqual([1, 1]);
    const fill = runOf({ transform: { ...CUT, fit: "fill" } });
    expect(pictured(fill, frame, footage, square)?.crop[0]).toBeCloseTo(0.5625, 6);
    expect(pictured(fill, frame, footage, square)?.crop[1]).toBe(1);
    const bare = runOf({});
    delete bare.media;
    expect(pictured(bare, frame, footage, square)).toBeNull();
  });

  it("are one for each layer that reads them, wherever it is drawn", () => {
    const of = (time: number) => ({ media: "m1", time, crop: [1, 1] as const });
    const pictures = new Map([0, 1, 2, 3, 4].map((layer) => [layer, of(layer)] as const));
    const draw = (layer: number, transform: Transform): LayerDraw => ({ layer, transform });
    const needs = personNeeds(
      compositor,
      [
        draw(0, CUT),
        draw(0, CUT),
        draw(1, IDENTITY),
        { ...draw(2, IDENTITY), matte: { source: draw(3, CUT), channel: "alpha", invert: false } },
        {
          ...draw(9, IDENTITY),
          transition: { from: draw(1, IDENTITY), to: draw(4, CUT), pair: {} as never, t: 0 },
        },
        draw(8, CUT),
      ],
      pictures,
    );
    expect([...needs.keys()]).toEqual([0, 3, 4]);
    expect(needs.get(3)).toEqual({ input: "personMask", media: "m1", time: 3 });
  });

  it("look two seconds ahead, past a cut and back through reversed footage", () => {
    const timeline = toTimeline([
      cut({ out: s(1) }),
      cut({ source: 1, media: "m2", start: s(1), in: s(5), out: s(9), reverse: s(20) }),
      cut({ source: 2, media: "m3", layer: 1, transform: IDENTITY }),
    ]);
    const ahead = personNeedsAhead(compositor, timeline, 0);
    expect([...new Set(ahead.map((n) => n.media))]).toEqual(["m1", "m2"]);
    expect(ahead.filter((n) => n.media === "m2").map((n) => n.time)).toEqual(
      [1, 1.25, 1.5, 1.75, 2].map((t) => s(20) - s(5) - s(t - 1)),
    );
    const also = personNeedsAhead(compositor, timeline, 0, new Set([1]));
    expect(also.some((n) => n.media === "m3")).toBe(true);
  });

  it("without a service, nothing is given and the reason is said", () => {
    let given: unknown;
    const state = givePersons(
      { setPersons: (persons) => (given = persons) },
      null,
      new Map([[0, { input: "personMask" as const, media: "m1", time: 0 }]]),
      new Map(),
    );
    expect(given).toEqual(new Map());
    expect(state).toEqual({
      exact: 0,
      waiting: 0,
      unavailable: ["There is no input service"],
    });
  });
});
