import { describe, expect, it } from "vitest";
import "./basic-commands";
import "./editing-commands";
import "./keyframe-commands";
import "./media-commands";
import "./timeline-commands";
import { createId } from "./ids";
import { evaluateSequence, frameAt } from "./evaluate";
import { valueAt, type Key } from "./keyframes";
import { newProject } from "./new-project";
import { ProjectStore } from "./store";

const SEC = 705_600_000;

/** A store with two 4-second clips at 0 and 10 s on a video track. */
function setup() {
  const store = new ProjectStore(newProject("Keys"));
  const sequence = store.project.sequences[0];
  if (!sequence) throw new Error("no sequence");
  const media = createId();
  const track = createId();
  const clips = [createId(), createId()];
  const run = (command: { type: string; payload: unknown }) => {
    const result = store.dispatch(command);
    if (!result.ok) throw new Error(JSON.stringify(result.error));
    return result;
  };
  run({
    type: "media.import",
    payload: {
      items: [
        {
          id: media,
          name: "a.mp4",
          link: "copy",
          path: "media/a.mp4",
          fingerprint: { size: 1, modified: 0, head: "x" },
          duration: 60 * SEC,
          video: { width: 1920, height: 1080, fps: [30, 1], codec: "avc" },
        },
      ],
    },
  });
  run({ type: "track.add", payload: { sequence: sequence.id, id: track, kind: "video" } });
  run({
    type: "clip.add",
    payload: {
      track,
      clips: clips.map((id, i) => ({ id, media, start: i * 10 * SEC, duration: 4 * SEC })),
    },
  });
  const transform = (id: string) =>
    store.project.sequences[0]?.tracks[0]?.clips
      .find((c) => c.id === id)
      ?.components.find((c) => (c as { type: string }).type === "transform") as
      (Record<string, unknown> & { keys?: Record<string, Key[]> }) | undefined;
  return { store, clips, run, transform };
}

describe("keyframe.add", () => {
  it("keys the current value, several fields and clips in one step", () => {
    const { store, clips, run, transform } = setup();
    run({
      type: "component.setMany",
      payload: { clips, component: "transform", field: "rotation", value: 30 },
    });
    const steps = store.undoLabels.length;
    // A group key at 1 s into the first clip (and 1 s before the second: outside it).
    expect(
      store.dispatch({
        type: "keyframe.add",
        payload: { clips, component: "transform", fields: ["rotation"], time: 11 * SEC },
      }).ok,
    ).toBe(false); // the time is outside the first clip
    run({
      type: "keyframe.add",
      payload: {
        clips: [clips[0]],
        component: "transform",
        fields: ["rotation", "position"],
        time: SEC,
      },
    });
    expect(store.undoLabels.length).toBe(steps + 1);
    const keys = transform(clips[0] ?? "")?.keys;
    expect(keys?.["rotation"]).toEqual([{ t: SEC, v: 30, ease: "auto" }]);
    expect(keys?.["position"]).toEqual([{ t: SEC, v: [0, 0], ease: "auto" }]);
  });

  it("adding a key between two keeps the motion", () => {
    const { clips, run, transform } = setup();
    const id = clips[0] ?? "";
    run({
      type: "keyframe.add",
      payload: { clips: [id], component: "transform", fields: ["rotation"], time: 0 },
    });
    run({
      type: "keyframe.add",
      payload: { clips: [id], component: "transform", fields: ["rotation"], time: 4 * SEC },
    });
    run({
      type: "component.setMany",
      payload: { clips: [id], component: "transform", field: "rotation", value: 90, time: 4 * SEC },
    });
    const before = transform(id)?.keys?.["rotation"] ?? [];
    expect(before.map((k) => k.v)).toEqual([0, 90]);
    run({
      type: "keyframe.add",
      payload: { clips: [id], component: "transform", fields: ["rotation"], time: 1.3 * SEC },
    });
    const after = transform(id)?.keys?.["rotation"] ?? [];
    expect(after).toHaveLength(3);
    for (let t = 0; t <= 4 * SEC; t += SEC / 7)
      expect(valueAt(after, t)).toBeCloseTo(valueAt(before, t) as number, 6);
  });
});

describe("component.setMany with a time", () => {
  it("edits the key at that time on an animated field, and the value on a plain one", () => {
    const { clips, run, transform } = setup();
    const id = clips[0] ?? "";
    run({
      type: "keyframe.add",
      payload: { clips: [id], component: "transform", fields: ["position"], time: 0 },
    });
    run({
      type: "component.setMany",
      payload: {
        clips: [id],
        component: "transform",
        field: "position",
        index: 0,
        value: 0.25,
        time: 2 * SEC,
      },
    });
    const keys = transform(id)?.keys?.["position"] ?? [];
    expect(keys.map((k) => [k.t, k.v])).toEqual([
      [0, [0, 0]],
      [2 * SEC, [0.25, 0]],
    ]);
    run({
      type: "component.setMany",
      payload: { clips: [id], component: "transform", field: "opacity", value: 0.5, time: 2 * SEC },
    });
    expect(transform(id)?.["opacity"]).toBe(0.5);
    expect(transform(id)?.keys?.["opacity"]).toBeUndefined();
  });
});

describe("keyframe.remove / move / ease", () => {
  function animated() {
    const s = setup();
    const id = s.clips[0] ?? "";
    for (const [time, value] of [
      [0, 0],
      [2 * SEC, 1],
    ] as const) {
      s.run({
        type: "keyframe.add",
        payload: { clips: [id], component: "transform", fields: ["opacity"], time },
      });
      s.run({
        type: "component.setMany",
        payload: { clips: [id], component: "transform", field: "opacity", value, time },
      });
    }
    return { ...s, id };
  }

  it("removing the last key leaves the property at that value", () => {
    const { id, run, store, transform } = animated();
    run({
      type: "keyframe.remove",
      payload: { clips: [id], component: "transform", fields: ["opacity"], time: 0 },
    });
    run({
      type: "keyframe.remove",
      payload: { clips: [id], component: "transform", fields: ["opacity"], time: 2 * SEC },
    });
    expect(transform(id)?.keys).toBeUndefined();
    expect(transform(id)?.["opacity"]).toBe(1);
    expect(
      store.dispatch({
        type: "keyframe.remove",
        payload: { clips: [id], component: "transform", fields: ["opacity"], time: SEC },
      }),
    ).toMatchObject({ ok: false, error: { code: "not-found" } });
  });

  it("moves a key within the clip, but not onto another key or out of the clip", () => {
    const { id, run, store, transform } = animated();
    run({
      type: "keyframe.move",
      payload: {
        clip: id,
        component: "transform",
        fields: ["opacity"],
        from: 2 * SEC,
        to: 3 * SEC,
      },
    });
    expect(transform(id)?.keys?.["opacity"]?.map((k) => k.t)).toEqual([0, 3 * SEC]);
    const move = (to: number) =>
      store.dispatch({
        type: "keyframe.move",
        payload: { clip: id, component: "transform", fields: ["opacity"], from: 3 * SEC, to },
      });
    expect(move(0)).toMatchObject({ ok: false, error: { code: "rejected" } });
    expect(move(5 * SEC)).toMatchObject({ ok: false, error: { code: "rejected" } });
  });

  it("moves keys of several components at one time together, or none of them", () => {
    const { id, run, store, transform } = animated();
    const mask = () =>
      store.project.sequences[0]?.tracks[0]?.clips
        .find((c) => c.id === id)
        ?.components.find((c) => (c as { type: string }).type === "mask") as
        { keys?: Record<string, Key[]> } | undefined;
    for (const time of [2 * SEC, 3 * SEC])
      run({
        type: "keyframe.add",
        payload: { clips: [id], component: "mask", fields: ["feather"], time },
      });
    const steps = store.undoLabels.length;
    run({
      type: "keyframe.move",
      payload: {
        clip: id,
        component: "transform",
        fields: ["opacity"],
        also: [{ component: "mask", fields: ["feather"] }],
        from: 2 * SEC,
        to: SEC,
      },
    });
    expect(store.undoLabels.length).toBe(steps + 1);
    expect(transform(id)?.keys?.["opacity"]?.map((k) => k.t)).toEqual([0, SEC]);
    expect(mask()?.keys?.["feather"]?.map((k) => k.t)).toEqual([SEC, 3 * SEC]);
    // Onto the mask's other key: refused, and the transform key stays too.
    const before = store.project;
    expect(
      store.dispatch({
        type: "keyframe.move",
        payload: {
          clip: id,
          component: "transform",
          fields: ["opacity"],
          also: [{ component: "mask", fields: ["feather"] }],
          from: SEC,
          to: 3 * SEC,
        },
      }),
    ).toMatchObject({ ok: false, error: { code: "rejected" } });
    expect(store.project).toBe(before);
  });

  it("applies an ease preset to the key at a time", () => {
    const { id, run, transform } = animated();
    run({
      type: "keyframe.ease",
      payload: {
        clips: [id],
        component: "transform",
        fields: ["opacity"],
        time: 0,
        preset: "hold",
      },
    });
    const keys = transform(id)?.keys?.["opacity"] ?? [];
    expect(keys[0]?.ease).toBe("hold");
    expect(valueAt(keys, SEC)).toBe(0);
  });
});

describe("trims keep the motion", () => {
  it("trimming an animated clip's start leaves what is still visible unchanged", () => {
    const { clips, run, store } = setup();
    const id = clips[0] ?? "";
    for (const [time, value] of [
      [0, [0, 0]],
      [SEC, [0.3, -0.2]],
      [3 * SEC, [-0.1, 0.25]],
    ] as const) {
      run({
        type: "keyframe.add",
        payload: { clips: [id], component: "transform", fields: ["position"], time },
      });
      run({
        type: "component.setMany",
        payload: {
          clips: [id],
          component: "transform",
          field: "position",
          value: [...value],
          time,
        },
      });
    }
    const clip = () => store.project.sequences[0]?.tracks[0]?.clips.find((c) => c.id === id);
    const at = (timeline: number) => {
      const c = clip();
      const keys = (c?.components[0] as { keys: { position: Key[] } }).keys.position;
      return valueAt(keys, timeline - (c?.start ?? 0)) as number[];
    };
    const before = Array.from({ length: 30 }, (_, i) => at(1.3 * SEC + (i * 2.7 * SEC) / 29));
    run({ type: "clip.trim", payload: { clips: [id], edge: "start", delta: 1.3 * SEC } });
    expect(clip()?.start).toBe(1.3 * SEC);
    const after = Array.from({ length: 30 }, (_, i) => at(1.3 * SEC + (i * 2.7 * SEC) / 29));
    after.forEach((v, i) => {
      expect(v[0]).toBeCloseTo(before[i]?.[0] ?? NaN, 6);
      expect(v[1]).toBeCloseTo(before[i]?.[1] ?? NaN, 6);
    });
  });
});

describe("record mode (component.setMany with record)", () => {
  it("keys an unanimated field at the time, holding the new value, in one step", () => {
    const { store, clips, run, transform } = setup();
    const id = clips[0] ?? "";
    const steps = store.undoLabels.length;
    run({
      type: "component.setMany",
      payload: {
        clips: [id],
        component: "transform",
        field: "rotation",
        value: 45,
        time: 2 * SEC,
        record: true,
      },
    });
    expect(store.undoLabels.length).toBe(steps + 1);
    expect(transform(id)?.keys?.["rotation"]).toEqual([{ t: 2 * SEC, v: 45, ease: "auto" }]);
    // A second change at another time adds a key; the first stays.
    run({
      type: "component.setMany",
      payload: {
        clips: [id],
        component: "transform",
        field: "position",
        index: 0,
        value: 0.25,
        time: SEC,
        record: true,
      },
    });
    expect(transform(id)?.keys?.["position"]?.[0]?.v).toEqual([0.25, 0]);
    store.undo();
    store.undo();
    expect(transform(id)?.keys).toBeUndefined();
  });

  it("sets fields that cannot animate as plain values, and refuses a time off the clip", () => {
    const { store, clips, run } = setup();
    const id = clips[0] ?? "";
    run({
      type: "component.setMany",
      payload: {
        clips: [id],
        component: "transform",
        field: "fit",
        value: "fill",
        time: SEC,
        record: true,
      },
    });
    const transform = store.project.sequences[0]?.tracks[0]?.clips[0]?.components[0] as {
      fit: string;
      keys?: unknown;
    };
    expect(transform.fit).toBe("fill");
    expect(transform.keys).toBeUndefined();
    const result = store.dispatch({
      type: "component.setMany",
      payload: {
        clips: [id],
        component: "transform",
        field: "rotation",
        value: 10,
        time: 8 * SEC,
        record: true,
      },
    });
    expect(result.ok).toBe(false);
    expect(
      store.dispatch({
        type: "component.setMany",
        payload: { clips: [id], component: "transform", field: "rotation", value: 1, record: true },
      }).ok,
    ).toBe(false); // record mode needs a time
  });
});

describe("keyframe.easeAt", () => {
  it("eases every key at a time on the selected clips, whatever the property", () => {
    const { store, clips, run, transform } = setup();
    const id = clips[0] ?? "";
    for (const time of [0, 2 * SEC])
      for (const field of ["rotation", "opacity"])
        run({
          type: "component.setMany",
          payload: {
            clips: [id],
            component: "transform",
            field,
            value: time === 0 ? 0 : field === "opacity" ? 0.5 : 90,
            time,
            record: true,
          },
        });
    const steps = store.undoLabels.length;
    run({ type: "keyframe.easeAt", payload: { clips: [id], time: 0, preset: "hold" } });
    expect(store.undoLabels.length).toBe(steps + 1);
    expect(transform(id)?.keys?.["rotation"]?.[0]?.ease).toBe("hold");
    expect(transform(id)?.keys?.["opacity"]?.[0]?.ease).toBe("hold");
    expect(transform(id)?.keys?.["rotation"]?.[1]?.ease).not.toBe("hold");
    run({
      type: "keyframe.easeAt",
      payload: { clips: [id], time: 0, bezier: [0.42, 0, 0.58, 1] },
    });
    expect(transform(id)?.keys?.["rotation"]?.[0]?.out).toEqual([0.42 * 2 * SEC, 0]);
    expect(
      store.dispatch({
        type: "keyframe.easeAt",
        payload: { clips: [id], time: SEC, preset: "linear" },
      }).ok,
    ).toBe(false); // no key there
  });
});

describe("keyframe.behaviour", () => {
  function looping() {
    const env = setup();
    const id = env.clips[0] ?? "";
    for (const [time, value] of [
      [0, 0],
      [SEC, 90],
    ] as const)
      env.run({
        type: "component.setMany",
        payload: {
          clips: [id],
          component: "transform",
          field: "rotation",
          value,
          time,
          record: true,
        },
      });
    env.run({
      type: "keyframe.behaviour",
      payload: { clips: [id], component: "transform", fields: ["rotation"], after: "loop" },
    });
    const clip = () =>
      env.store.project.sequences[0]?.tracks[0]?.clips.find((c) => c.id === id) as {
        start: number;
        duration: number;
        components: { type: string; keys?: Record<string, Key[]> }[];
      };
    const rotation = (timeline: number) => {
      const c = clip();
      const keys = c.components.find((x) => x.type === "transform")?.keys?.["rotation"] ?? [];
      return valueAt(keys, timeline - c.start) as number;
    };
    return { ...env, id, clip, rotation };
  }

  it("sets either side in one step and puts it on the end keys", () => {
    const { store, id, transform, run, rotation } = looping();
    expect(transform(id)?.keys?.["rotation"]?.[1]?.after).toBe("loop");
    expect(Object.is(rotation(1.25 * SEC), rotation(0.25 * SEC))).toBe(true);
    expect(rotation(2 * SEC)).toBe(90);
    expect(rotation(3 * SEC)).toBe(90);
    run({
      type: "keyframe.behaviour",
      payload: { clips: [id], component: "transform", fields: ["rotation"], after: "hold" },
    });
    expect(transform(id)?.keys?.["rotation"]?.[1]?.after).toBeUndefined();
    store.undo();
    expect(transform(id)?.keys?.["rotation"]?.[1]?.after).toBe("loop");
  });

  it("a key added after the last moves `after` onto it", () => {
    const { id, transform, run } = looping();
    run({
      type: "component.setMany",
      payload: {
        clips: [id],
        component: "transform",
        field: "rotation",
        value: 0,
        time: 2 * SEC,
        record: true,
      },
    });
    const keys = transform(id)?.keys?.["rotation"] ?? [];
    expect(keys.map((k) => k.after)).toEqual([undefined, undefined, "loop"]);
  });

  it("moving or removing an end key keeps the behaviour on the new end", () => {
    const { id, transform, run } = looping();
    run({
      type: "keyframe.move",
      payload: { clip: id, component: "transform", fields: ["rotation"], from: SEC, to: 0.5 * SEC },
    });
    run({
      type: "component.setMany",
      payload: {
        clips: [id],
        component: "transform",
        field: "rotation",
        value: 30,
        time: 0.25 * SEC,
        record: true,
      },
    });
    run({
      type: "keyframe.remove",
      payload: { clips: [id], component: "transform", fields: ["rotation"], time: 0.5 * SEC },
    });
    const keys = transform(id)?.keys?.["rotation"] ?? [];
    expect(keys.map((k) => k.t)).toEqual([0, 0.25 * SEC]);
    expect(keys[1]?.after).toBe("loop");
  });

  it("trims and splits keep a looping motion exactly, and a rejoin gives the list back", () => {
    const { store, id, run, clip, rotation } = looping();
    const T = (seconds: number) => Math.round(seconds * SEC);
    const sample = () => Array.from({ length: 40 }, (_, i) => rotation(T(1.7 + i * 0.05)));
    const before = sample();
    const keysBefore = JSON.stringify(clip().components);
    run({ type: "clip.split", payload: { clips: [id], t: T(2.2) } });
    run({ type: "clip.trim", payload: { clips: [id], edge: "start", delta: T(1.7) } });
    const right = store.project.sequences[0]?.tracks[0]?.clips[1] as {
      id: string;
      start: number;
      components: { type: string; keys?: Record<string, Key[]> }[];
    };
    const both = (timeline: number) => {
      const c = timeline < right.start ? clip() : right;
      const keys = c.components.find((x) => x.type === "transform")?.keys?.["rotation"] ?? [];
      return valueAt(keys, timeline - c.start) as number;
    };
    const after = Array.from({ length: 40 }, (_, i) => both(T(1.7 + i * 0.05)));
    after.forEach((v, i) => expect(Object.is(v, before[i])).toBe(true));
    // The left half's keys now start before it.
    const left = clip().components.find((x) => x.type === "transform")?.keys?.["rotation"];
    expect(left?.[0]?.t).toBe(-T(1.7));
    // Undo the trim, then rejoin: the keys are the original list.
    store.undo();
    run({ type: "clip.join", payload: { clips: [id] } });
    expect(JSON.stringify(clip().components)).toBe(keysBefore);
  });

  it("a speed change moves a looping list's keys outside the clip too, keeping its motion", () => {
    const { id, run, clip } = looping();
    const T = (seconds: number) => Math.round(seconds * SEC);
    const keys = () =>
      clip().components.find((x) => x.type === "transform")?.keys?.["rotation"] ?? [];
    const at = (clipTime: number) => valueAt(keys(), clipTime) as number;
    // Trimmed so both keys lie before the clip: the picture is all loop.
    run({ type: "clip.trim", payload: { clips: [id], edge: "start", delta: T(1.7) } });
    expect(keys().map((k) => k.t)).toEqual([-T(1.7), -T(0.7)]);
    const before = Array.from({ length: 30 }, (_, i) => at(T(i * 0.1)));
    // Twice as fast: the keys come half as far before the clip, the loop twice as quick.
    run({ type: "clip.speed", payload: { clips: [id], speed: 2 } });
    expect(keys().map((k) => k.t)).toEqual([-T(0.85), -T(0.35)]);
    expect(keys()[1]?.after).toBe("loop");
    Array.from({ length: 15 }, (_, i) => at(T(i * 0.1))).forEach((v, i) =>
      expect(v).toBeCloseTo(before[2 * i] as number, 6),
    );
    // Back to normal speed: the keys and the motion are what they were.
    run({ type: "clip.speed", payload: { clips: [id], speed: 1 } });
    expect(keys().map((k) => k.t)).toEqual([-T(1.7), -T(0.7)]);
    Array.from({ length: 30 }, (_, i) => at(T(i * 0.1))).forEach((v, i) =>
      expect(v).toBeCloseTo(before[i] as number, 6),
    );
  });

  it("a list that holds is still clamped into the clip by a speed change", () => {
    const { id, run, clip } = looping();
    run({
      type: "keyframe.behaviour",
      payload: { clips: [id], component: "transform", fields: ["rotation"], after: "hold" },
    });
    run({ type: "clip.trim", payload: { clips: [id], edge: "start", delta: SEC / 2 } });
    run({ type: "clip.speed", payload: { clips: [id], speed: 2 } });
    const keys = clip().components.find((x) => x.type === "transform")?.keys?.["rotation"] ?? [];
    expect(keys.every((k) => k.t >= 0 && k.t <= clip().duration)).toBe(true);
  });
});

describe("separated pairs (S5.3)", () => {
  /** Position keyed at 0 and 4 s, eased, on the first clip. */
  function moving() {
    const context = setup();
    const id = context.clips[0] ?? "";
    for (const [time, value] of [
      [0, [0, 0]],
      [4 * SEC, [0.5, -0.25]],
    ] as const) {
      context.run({
        type: "keyframe.add",
        payload: { clips: [id], component: "transform", fields: ["position"], time },
      });
      context.run({
        type: "component.setMany",
        payload: { clips: [id], component: "transform", field: "position", value, time },
      });
    }
    context.run({
      type: "keyframe.ease",
      payload: {
        clips: [id],
        component: "transform",
        fields: ["position"],
        time: 0,
        preset: "ease-out",
      },
    });
    return { ...context, id };
  }
  const at = (keys: Record<string, Key[]> | undefined, t: number, separated: boolean) => {
    if (!separated) return valueAt(keys?.["position"] ?? [], t) as number[];
    return [valueAt(keys?.["position.x"] ?? [], t), valueAt(keys?.["position.y"] ?? [], t)];
  };

  it("separating and joining are one step each and keep the motion", () => {
    const { store, id, run, transform } = moving();
    const before = transform(id)?.keys;
    const steps = store.undoLabels.length;
    run({
      type: "keyframe.separate",
      payload: { clips: [id], component: "transform", field: "position", separated: true },
    });
    expect(store.undoLabels.length).toBe(steps + 1);
    expect(transform(id)?.["separated"]).toEqual(["position"]);
    const split = transform(id)?.keys;
    expect(split?.["position"]).toBeUndefined();
    for (let t = 0; t <= 4 * SEC; t += SEC / 9) {
      const want = at(before, t, false);
      const got = at(split, t, true) as number[];
      expect(got[0]).toBeCloseTo(want[0] as number, 9);
      expect(got[1]).toBeCloseTo(want[1] as number, 9);
    }
    run({
      type: "keyframe.separate",
      payload: { clips: [id], component: "transform", field: "position", separated: false },
    });
    expect(transform(id)?.["separated"]).toBeUndefined();
    const joined = transform(id)?.keys;
    for (let t = 0; t <= 4 * SEC; t += SEC / 9) {
      const want = at(before, t, false);
      const got = at(joined, t, false);
      expect(got[0]).toBeCloseTo(want[0] as number, 9);
      expect(got[1]).toBeCloseTo(want[1] as number, 9);
    }
  });

  it("keys one axis by name; the whole pair's name keys both; refuses an axis of a joined pair", () => {
    const { store, clips, run, transform } = setup();
    const id = clips[0] ?? "";
    const axisKey = (time: number) =>
      store.dispatch({
        type: "keyframe.add",
        payload: { clips: [id], component: "transform", fields: ["position.x"], time },
      });
    const refused = axisKey(SEC);
    expect(refused.ok).toBe(false);
    run({
      type: "keyframe.separate",
      payload: { clips: [id], component: "transform", field: "position", separated: true },
    });
    run({
      type: "component.setMany",
      payload: { clips: [id], component: "transform", field: "position", value: [0.1, 0.2] },
    });
    expect(axisKey(SEC).ok).toBe(true);
    expect(transform(id)?.keys?.["position.x"]).toEqual([{ t: SEC, v: 0.1, ease: "auto" }]);
    expect(transform(id)?.keys?.["position.y"]).toBeUndefined();
    // The inspector's X row edits the X key; the Y row, unkeyed, the stored element.
    run({
      type: "component.setMany",
      payload: {
        clips: [id],
        component: "transform",
        field: "position",
        index: 0,
        value: 0.3,
        time: SEC,
      },
    });
    run({
      type: "component.setMany",
      payload: {
        clips: [id],
        component: "transform",
        field: "position",
        index: 1,
        value: -0.4,
        time: SEC,
      },
    });
    expect(transform(id)?.keys?.["position.x"]?.[0]?.v).toBe(0.3);
    expect(transform(id)?.["position"]).toEqual([0.1, -0.4]);
    // A whole pair (the viewer's move handle) goes to each axis.
    run({
      type: "component.setMany",
      payload: {
        clips: [id],
        component: "transform",
        field: "position",
        value: [0.5, 0.6],
        time: SEC,
      },
    });
    expect(transform(id)?.keys?.["position.x"]?.[0]?.v).toBe(0.5);
    expect(transform(id)?.["position"]).toEqual([0.1, 0.6]);
    // "position" keys both axes, then removing its last keys leaves the values in the pair.
    run({
      type: "keyframe.add",
      payload: { clips: [id], component: "transform", fields: ["position"], time: 2 * SEC },
    });
    expect(transform(id)?.keys?.["position.y"]).toHaveLength(1);
    run({
      type: "keyframe.remove",
      payload: { clips: [id], component: "transform", fields: ["position"], time: 2 * SEC },
    });
    run({
      type: "keyframe.remove",
      payload: { clips: [id], component: "transform", fields: ["position.x"], time: SEC },
    });
    expect(transform(id)?.keys).toBeUndefined();
    expect(transform(id)?.["position"]).toEqual([0.5, 0.6]);
  });

  it("the evaluator draws each axis from its own keys", () => {
    const { id, run, store, transform } = moving();
    run({
      type: "keyframe.separate",
      payload: { clips: [id], component: "transform", field: "position", separated: true },
    });
    // Y now holds still from 1 s: its own key list, its own timing.
    run({
      type: "keyframe.remove",
      payload: { clips: [id], component: "transform", fields: ["position.y"], time: 4 * SEC },
    });
    const keys = transform(id)?.keys;
    const sequence = store.project.sequences[0]?.id ?? "";
    const graph = evaluateSequence(store.project, sequence);
    for (const t of [0, SEC, 2.5 * SEC, 3.9 * SEC]) {
      const layer = frameAt(graph, t).layers[0];
      expect(layer?.transform.x).toBeCloseTo(valueAt(keys?.["position.x"] ?? [], t) as number, 9);
      expect(layer?.transform.y).toBe(0);
    }
  });

  it("refuses to join axes that move with different timing", () => {
    const { id, run, store, transform } = moving();
    run({
      type: "keyframe.separate",
      payload: { clips: [id], component: "transform", field: "position", separated: true },
    });
    run({
      type: "keyframe.ease",
      payload: {
        clips: [id],
        component: "transform",
        fields: ["position.x"],
        time: 0,
        preset: "linear",
      },
    });
    const result = store.dispatch({
      type: "keyframe.separate",
      payload: { clips: [id], component: "transform", field: "position", separated: false },
    });
    expect(result.ok).toBe(false);
    expect(transform(id)?.["separated"]).toEqual(["position"]);
  });

  it("a freeze frame of a separated clip freezes each axis into the pair", () => {
    const { id, run, store, transform } = moving();
    run({
      type: "keyframe.separate",
      payload: { clips: [id], component: "transform", field: "position", separated: true },
    });
    const want = at(transform(id)?.keys, 2 * SEC, true);
    const stillId = createId();
    run({
      type: "clip.freeze",
      payload: { clip: id, t: 2 * SEC, duration: SEC, id: stillId },
    });
    const still = store.project.sequences[0]?.tracks[0]?.clips.find((c) => c.id === stillId);
    const frozen = still?.components.find((c) => (c as { type: string }).type === "transform") as {
      position: number[];
      keys?: unknown;
    };
    expect(frozen.keys).toBeUndefined();
    expect(frozen.position[0]).toBeCloseTo(want[0] as number, 9);
    expect(frozen.position[1]).toBeCloseTo(want[1] as number, 9);
  });
});

describe("keyframe.set (the graph editor)", () => {
  it("moves a key, changes its value and handles in one step, and checks directions", () => {
    const { store, clips, run, transform } = setup();
    const id = clips[0] ?? "";
    for (const time of [0, 2 * SEC])
      run({
        type: "keyframe.add",
        payload: { clips: [id], component: "transform", fields: ["rotation"], time },
      });
    const steps = store.undoLabels.length;
    run({
      type: "keyframe.set",
      payload: {
        clip: id,
        component: "transform",
        field: "rotation",
        time: 2 * SEC,
        to: 3 * SEC,
        value: 45,
        in: [-SEC / 2, -0.2],
      },
    });
    expect(store.undoLabels.length).toBe(steps + 1);
    expect(transform(id)?.keys?.["rotation"]?.[1]).toEqual({
      t: 3 * SEC,
      v: 45,
      ease: "bezier",
      in: [-SEC / 2, -0.2],
    });
    const bad = (payload: Record<string, unknown>) =>
      store.dispatch({
        type: "keyframe.set",
        payload: { clip: id, component: "transform", field: "rotation", time: 0, ...payload },
      }).ok;
    expect(bad({ out: [-1, 0] })).toBe(false);
    expect(bad({ in: [1, 0] })).toBe(false);
    expect(bad({ value: [1, 2] })).toBe(false);
    expect(bad({ to: 3 * SEC })).toBe(false); // a key is already there
    expect(bad({ out: null })).toBe(true);
  });
});
