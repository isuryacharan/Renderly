import { describe, expect, it } from "vitest";
import "./audio-effect-commands";
import "./basic-commands";
import "./editing-commands";
import "./keyframe-commands";
import "./timeline-commands";
import type { Command } from "./commands";
import { audioGraphHash, audioSourcesHash, evaluateAudio } from "./evaluate-audio";
import { clipSubject, masterSubject } from "./loudness";
import { CURRENT_VERSION, projectSchema, type Clip, type Project, type Track } from "./schema";
import { ProjectStore } from "./store";

const id = (prefix: string) => prefix.padEnd(16, "0");
const SEC = 705_600_000;
const SEQ = id("sq");
const V1 = id("tv1");
const T1 = id("tt1");
const A1 = id("ta1");
const AV = id("mav");
const EQ = id("e1");
const CO = id("c2");
const LI = id("k3");

const clip = (name: string, start: number, extra: Partial<Clip> = {}): Clip => ({
  id: id(`c${name}`),
  media: AV,
  start: start * SEC,
  duration: 4 * SEC,
  in: 0,
  speed: 1,
  enabled: true,
  components: [],
  ...extra,
});

const track = (trackId: string, kind: Track["kind"], clips: Clip[]) => ({
  id: trackId,
  kind,
  name: "",
  locked: false,
  hidden: false,
  muted: false,
  solo: false,
  magnetic: false,
  clips,
});

function project(): Project {
  return projectSchema().parse({
    format: "renderly",
    version: CURRENT_VERSION,
    id: id("pj"),
    name: "Audio effects",
    revision: 0,
    media: [
      {
        id: AV,
        name: "av.mp4",
        link: "handle",
        path: "av.mp4",
        fingerprint: { size: 1, modified: 1, head: "x" },
        duration: 60 * SEC,
        video: { width: 1920, height: 1080, fps: [30, 1], codec: "avc" },
        audio: { sampleRate: 48_000, channels: 2, codec: "aac", streams: 1 },
      },
    ],
    sequences: [
      {
        id: SEQ,
        name: "Main",
        width: 1920,
        height: 1080,
        fps: [30, 1],
        tracks: [
          track(V1, "video", [clip("a", 0)]),
          track(T1, "text", []),
          track(A1, "audio", [clip("m", 2)]),
        ],
      },
    ],
  }) as Project;
}

function setup() {
  const store = new ProjectStore(project());
  const ok = (command: Command) => {
    const result = store.dispatch(command);
    if (!result.ok) throw new Error(JSON.stringify(result.error));
  };
  const fails = (command: Command) => {
    const result = store.dispatch(command);
    expect(result.ok).toBe(false);
    return result.ok ? undefined : result.error;
  };
  const sequence = () => store.project.sequences[0] as Project["sequences"][number];
  const clipOf = (trackId: string) =>
    sequence().tracks.find((t) => t.id === trackId)?.clips[0] as Clip;
  const audioEffects = (c: Clip) =>
    (c.components as { type: string; id?: string }[]).filter(
      (x) => x.type.startsWith("audio") && x.type !== "audio" && x.type !== "audioFade",
    );
  return { store, ok, fails, sequence, clipOf, audioEffects };
}

const add = (target: object, type: string, nodeId: string, values = {}, at?: number): Command => ({
  type: "audioEffect.add",
  payload: { target, type, id: nodeId, values, ...(at !== undefined ? { at } : {}) },
});

describe("audio effect commands", () => {
  it("add effects to clips in order, each with its defaults, one undo step each", () => {
    const { store, ok, clipOf, audioEffects } = setup();
    ok(add({ clips: [id("ca"), id("cm")] }, "audioEq", EQ, { peak1Gain: 4 }));
    ok(add({ clips: [id("ca")] }, "audioLimiter", LI));
    ok(add({ clips: [id("ca")] }, "audioCompressor", CO, {}, 1));
    const a = audioEffects(clipOf(V1));
    expect(a.map((e) => e.type)).toEqual(["audioEq", "audioCompressor", "audioLimiter"]);
    expect(a[0]).toMatchObject({ id: EQ, enabled: true, peak1Gain: 4, lowCut: false });
    expect(audioEffects(clipOf(A1))).toHaveLength(1);
    store.undo();
    store.undo();
    store.undo();
    expect(audioEffects(clipOf(V1))).toHaveLength(0);
  });

  it("refuse clips without sound, values out of range, unknown fields and a second id", () => {
    const { ok, fails } = setup();
    expect(fails(add({ clips: [id("cx")] }, "audioEq", EQ))?.code).toBe("not-found");
    expect(fails(add({ clips: [id("ca")] }, "audioEq", EQ, { peak1Gain: 40 }))?.message).toMatch(
      /peak1Gain/,
    );
    expect(fails(add({ clips: [id("ca")] }, "audioEq", EQ, { ratio: 2 }))?.message).toMatch(
      /no field ratio/,
    );
    ok(add({ clips: [id("ca")] }, "audioEq", EQ));
    fails(add({ clips: [id("ca")] }, "audioCompressor", EQ));
    fails(add({ track: T1 }, "audioEq", EQ));
  });

  it("set values and on/off on clips, tracks and the master", () => {
    const { ok, clipOf, audioEffects, sequence } = setup();
    ok(add({ clips: [id("ca")] }, "audioCompressor", CO));
    ok(add({ track: A1 }, "audioEq", EQ, { lowCut: true }));
    ok(add({ master: SEQ }, "audioLimiter", LI, { ceiling: -2 }));
    ok({
      type: "audioEffect.set",
      payload: { target: { clips: [id("ca")] }, id: CO, values: { ratio: 8 }, enabled: false },
    });
    expect(audioEffects(clipOf(V1))[0]).toMatchObject({ ratio: 8, enabled: false });
    ok({
      type: "audioEffect.set",
      payload: { target: { track: A1 }, id: EQ, values: { lowCutFrequency: 120 } },
    });
    expect(sequence().tracks[2]?.audioEffects?.[0]).toMatchObject({
      type: "audioEq",
      lowCutFrequency: 120,
    });
    expect(sequence().masterEffects?.[0]).toMatchObject({
      type: "audioLimiter",
      ceiling: -2,
      release: 50,
    });
  });

  it("key a clip's effect through the keyframe commands, and edit the key at a time", () => {
    const { ok, fails, clipOf, audioEffects } = setup();
    ok(add({ clips: [id("ca")] }, "audioEq", EQ));
    ok({
      type: "keyframe.add",
      payload: {
        clips: [id("ca")],
        component: "audioEq",
        effect: EQ,
        fields: ["peak1Gain"],
        time: SEC,
      },
    });
    ok({
      type: "audioEffect.set",
      payload: { target: { clips: [id("ca")] }, id: EQ, values: { peak1Gain: 6 }, time: 3 * SEC },
    });
    const eq = audioEffects(clipOf(V1))[0] as { keys?: Record<string, { t: number; v: number }[]> };
    expect(eq.keys?.["peak1Gain"]?.map((k) => [k.t, k.v])).toEqual([
      [SEC, 0],
      [3 * SEC, 6],
    ]);
    fails({
      type: "audioEffect.set",
      payload: { target: { clips: [id("ca")] }, id: EQ, values: { peak1Gain: 1 } },
    });
    // On/off switches cannot be keyed.
    fails({
      type: "keyframe.add",
      payload: {
        clips: [id("ca")],
        component: "audioEq",
        effect: EQ,
        fields: ["lowCut"],
        time: SEC,
      },
    });
  });

  it("move and remove, leaving an empty track or master chain unstored", () => {
    const { ok, clipOf, audioEffects, sequence } = setup();
    ok(add({ clips: [id("ca")] }, "audioEq", EQ));
    ok(add({ clips: [id("ca")] }, "audioLimiter", LI));
    ok({ type: "audioEffect.move", payload: { target: { clips: [id("ca")] }, id: LI, to: 0 } });
    expect(audioEffects(clipOf(V1)).map((e) => e.id)).toEqual([LI, EQ]);
    ok({ type: "audioEffect.remove", payload: { target: { clips: [id("ca")] }, id: LI } });
    expect(audioEffects(clipOf(V1)).map((e) => e.id)).toEqual([EQ]);
    ok(add({ master: SEQ }, "audioEq", EQ));
    ok(add({ master: SEQ }, "audioLimiter", LI));
    ok({ type: "audioEffect.move", payload: { target: { master: SEQ }, id: LI, to: 0 } });
    expect(sequence().masterEffects?.map((e) => e.id)).toEqual([LI, EQ]);
    ok({ type: "audioEffect.remove", payload: { target: { master: SEQ }, id: LI } });
    ok({ type: "audioEffect.remove", payload: { target: { master: SEQ }, id: EQ } });
    expect("masterEffects" in sequence()).toBe(false);
  });

  it("split keeps the chain on both halves, with the same ids", () => {
    const { ok, sequence, audioEffects } = setup();
    ok(add({ clips: [id("ca")] }, "audioCompressor", CO));
    ok({ type: "clip.split", payload: { clips: [id("ca")], t: 2 * SEC } });
    const clips = sequence().tracks[0]?.clips ?? [];
    expect(clips).toHaveLength(2);
    for (const c of clips) expect(audioEffects(c).map((e) => e.id)).toEqual([CO]);
  });
});

describe("evaluating chains", () => {
  it("puts clip, track and master chains in the graph, in order, with keys", () => {
    const { ok, store } = setup();
    ok(add({ clips: [id("ca")] }, "audioEq", EQ, { peak2Gain: -3 }));
    ok(add({ clips: [id("ca")] }, "audioLimiter", LI));
    ok({
      type: "keyframe.add",
      payload: {
        clips: [id("ca")],
        component: "audioEq",
        effect: EQ,
        fields: ["peak2Gain"],
        time: 0,
      },
    });
    ok(add({ track: A1 }, "audioCompressor", CO));
    ok(add({ master: SEQ }, "audioLimiter", LI));
    const graph = evaluateAudio(store.project, SEQ);
    const voice = graph.voices.find((v) => v.clip === id("ca"));
    expect(voice?.effects?.map((e) => e.type)).toEqual(["audioEq", "audioLimiter"]);
    expect(voice?.effects?.[0]?.values).toMatchObject({ peak2Gain: -3, lowCut: false });
    expect(voice?.effects?.[0]?.keys?.["peak2Gain"]).toHaveLength(1);
    expect(graph.tracks.find((t) => t.id === A1)?.effects?.[0]?.type).toBe("audioCompressor");
    expect(graph.masterEffects?.[0]?.type).toBe("audioLimiter");
  });

  it("restarts the sound (sources hash) only when a limiter comes or goes", () => {
    const { ok, store } = setup();
    const sources = () => audioSourcesHash(evaluateAudio(store.project, SEQ));
    const all = () => audioGraphHash(evaluateAudio(store.project, SEQ));
    const s0 = sources();
    const h0 = all();
    ok(add({ clips: [id("ca")] }, "audioEq", EQ));
    expect(sources()).toBe(s0);
    expect(all()).not.toBe(h0);
    ok(add({ track: A1 }, "audioLimiter", LI));
    const s1 = sources();
    expect(s1).not.toBe(s0);
    ok({
      type: "audioEffect.set",
      payload: { target: { track: A1 }, id: LI, values: {}, enabled: false },
    });
    expect(sources()).toBe(s1);
  });

  it("measures a clip with its own chain and without its track's; the master without its own", () => {
    const { ok, store } = setup();
    ok(add({ clips: [id("ca")] }, "audioCompressor", CO));
    ok(add({ track: V1 }, "audioEq", EQ));
    ok(add({ master: SEQ }, "audioLimiter", LI));
    const clip = clipSubject(store.project, SEQ, id("ca"));
    expect(clip?.graph.voices[0]?.effects?.[0]?.type).toBe("audioCompressor");
    expect(clip?.graph.tracks[0]?.effects).toBeUndefined();
    const master = masterSubject(store.project, SEQ);
    expect(master.graph.masterEffects).toBeUndefined();
    expect(master.graph.tracks[0]?.effects?.[0]?.type).toBe("audioEq");
  });

  it("refuses two audio effects with one id on a clip in a stored project", () => {
    const p = project() as unknown as {
      sequences: { tracks: { clips: { components: unknown[] }[] }[] }[];
    };
    const components = p.sequences[0]?.tracks[0]?.clips[0]?.components as unknown[];
    components.push({ type: "audioEq", id: EQ }, { type: "audioLimiter", id: EQ });
    expect(projectSchema().safeParse(p).success).toBe(false);
  });
});
