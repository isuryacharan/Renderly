import fc from "fast-check";
import { describe, expect, it } from "vitest";
import "./audio-effect-commands";
import "./basic-commands";
import "./editing-commands";
import "./keyframe-commands";
import "./reverse-command";
import "./timeline-commands";
import "./compound-commands";
import type { Command } from "./commands";
import {
  duckCorners,
  duckedKeys,
  duckingVoices,
  duckProblem,
  isDucked,
  speechOnTimeline,
} from "./duck";
import { evaluateAudio } from "./evaluate-audio";
import { valueAt, type Key } from "./keyframes";
import { serialiseProject } from "./migrate";
import { noiseSubject } from "./noise-reduction";
import { CURRENT_VERSION, projectSchema, type Clip, type Project } from "./schema";
import { ProjectStore } from "./store";

const id = (prefix: string) => prefix.padEnd(16, "0");
const SEC = 705_600_000;
const s = (seconds: number) => Math.round(seconds * SEC);
const SEQ = id("sq");
const MUSIC = id("cm");
const VOICE = id("cv");

const clip = (name: string, start: number, duration: number, extra: Partial<Clip> = {}) => ({
  id: id(name),
  media: id("mav"),
  start: s(start),
  duration: s(duration),
  in: 0,
  speed: 1,
  enabled: true,
  components: [],
  ...extra,
});

function project(): Project {
  const track = (name: string, kind: string, clips: unknown[]) => ({
    id: id(name),
    kind,
    name: "",
    locked: false,
    hidden: false,
    muted: false,
    solo: false,
    magnetic: false,
    clips,
  });
  return projectSchema().parse({
    format: "renderly",
    version: CURRENT_VERSION,
    id: id("pr"),
    name: "Ducking",
    revision: 0,
    packs: [],
    media: [
      {
        id: id("mav"),
        name: "a.wav",
        link: "handle",
        path: "a.wav",
        fingerprint: { size: 1, modified: 1, head: "x" },
        duration: s(60),
        video: { width: 1920, height: 1080, fps: [30, 1], codec: "avc" },
        audio: { sampleRate: 48_000, channels: 2, codec: "pcm", streams: 1 },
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
          track("t1", "video", [clip("cv", 0, 20)]),
          track("t2", "audio", [clip("cm", 1, 18)]),
        ],
      },
    ],
  });
}

const SHAPE = { amount: 12, fadeDown: s(0.3), fadeUp: s(0.5), hold: s(1) };
const speech = [
  { from: s(3), to: s(5) },
  { from: s(5.6), to: s(7) }, // a pause shorter than the hold
  { from: s(10), to: s(12) },
];

function setup() {
  const store = new ProjectStore(project());
  const ok = (command: Command) => {
    const result = store.dispatch(command);
    if (!result.ok) throw new Error(JSON.stringify(result.error));
  };
  const music = () =>
    store.project.sequences[0]?.tracks[1]?.clips.find((c) => c.id === MUSIC) as Clip;
  const audio = (c: Clip = music()) =>
    c.components.find((x) => (x as { type: string }).type === "audio") as unknown as {
      gain: number;
      unducked?: number;
      keys?: Record<string, Key[]>;
    };
  const duck = (over: object = {}) =>
    ok({ type: "audio.duck", payload: { clips: [MUSIC], speech, ...SHAPE, ...over } });
  const bytes = () => serialiseProject({ ...store.project, revision: 0 });
  /** The volume at timeline second `t`. */
  const level = (t: number, c: Clip = music()) => {
    const a = audio(c);
    const keys = a?.keys?.["gain"];
    return keys ? (valueAt(keys, s(t) - c.start) as number) : (a?.gain ?? 0);
  };
  return { store, ok, music, audio, duck, bytes, level };
}

describe("a ducking's corners", () => {
  const at = (corners: { t: number; by: number }[]) => corners.map((c) => [c.t / SEC, c.by]);

  it("is down when the speech starts, stays down over short pauses and comes back after", () => {
    expect(at(duckCorners(speech, SHAPE, s(20)))).toEqual([
      [2.7, 0],
      [3, -12],
      [7, -12],
      [7.5, 0],
      [9.7, 0],
      [10, -12],
      [12, -12],
      [12.5, 0],
    ]);
  });

  it("keeps the music down over a pause with no room for both fades", () => {
    const two = [
      { from: s(1), to: s(2) },
      { from: s(2.7), to: s(3) },
    ];
    expect(duckCorners(two, { ...SHAPE, hold: 0 }, s(20))).toHaveLength(4);
    const wider = [two[0] as { from: number; to: number }, { from: s(2.9), to: s(3.2) }];
    expect(duckCorners(wider, { ...SHAPE, hold: 0 }, s(20))).toHaveLength(8);
  });

  it("cuts what lies outside the clip, with the level it has at the edge", () => {
    const early = [{ from: s(-2), to: s(1) }];
    expect(at(duckCorners(early, SHAPE, s(20)))).toEqual([
      [0, -12],
      [1, -12],
      [1.5, 0],
    ]);
    const [first] = duckCorners([{ from: s(-2), to: s(-0.25) }], SHAPE, s(20));
    expect(first?.t).toBe(0);
    expect(first?.by).toBeCloseTo(-6, 6);
    expect(duckCorners([{ from: s(30), to: s(31) }], SHAPE, s(20))).toEqual([]);
    expect(duckCorners([{ from: s(-5), to: s(-1) }], SHAPE, s(20))).toEqual([]);
  });
});

describe("a volume with a ducking added", () => {
  it("is their sum everywhere, whatever the volume's own keyframes do", () => {
    const ease = fc.constantFrom("linear", "auto", "bezier", "hold") as fc.Arbitrary<Key["ease"]>;
    const keys = fc
      .uniqueArray(
        fc.record({
          t: fc.integer({ min: 0, max: 200 }),
          v: fc.integer({ min: -200, max: 100 }),
          ease,
        }),
        {
          selector: (k) => k.t,
          minLength: 1,
          maxLength: 6,
        },
      )
      .map((list) =>
        list
          .sort((a, b) => a.t - b.t)
          // Tenths of a second; levels that never come out even with a ducking of 11.37 dB.
          .map((k): Key => ({ t: s(k.t / 10), v: k.v / 10, ease: k.ease })),
      );
    const spans = fc.array(
      fc
        .tuple(fc.integer({ min: -30, max: 220 }), fc.integer({ min: 1, max: 40 }))
        .map(([from, length]) => ({ from: s(from / 10), to: s((from + length) / 10) })),
      { minLength: 1, maxLength: 4 },
    );
    fc.assert(
      fc.property(keys, spans, (volume, said) => {
        const corners = duckCorners(said, { ...SHAPE, amount: 11.37 }, s(20));
        fc.pre(corners.length > 0);
        const ducking = corners.map((c): Key => ({ t: c.t, v: c.by, ease: "linear" }));
        const sum = duckedKeys(volume, corners);
        for (let i = 1; i < sum.length; i++)
          expect((sum[i] as Key).t).toBeGreaterThan((sum[i - 1] as Key).t);
        for (let t = 0; t <= 20; t += 0.137) {
          const wanted = (valueAt(volume, s(t)) as number) + (valueAt(ducking, s(t)) as number);
          expect(Math.abs((valueAt(sum, s(t)) as number) - wanted)).toBeLessThan(1e-3);
        }
      }),
      { numRuns: 500 },
    );
  });
});

describe("speech on the timeline", () => {
  const found = [
    { from: s(4), to: s(6) },
    { from: s(11), to: s(13) },
  ];
  const seconds = (spans: { from: number; to: number }[]) =>
    spans.map((x) => [x.from / SEC, x.to / SEC].map((v) => Math.round(v * 1000) / 1000));
  const onTimeline = (p: Project) =>
    seconds(
      evaluateAudio(p, SEQ)
        .voices.filter((v) => v.clip === VOICE)
        .flatMap((v) => speechOnTimeline(v, found)),
    );

  it("follows trims, speed and reversed clips", () => {
    const { store, ok } = setup();
    expect(onTimeline(store.project)).toEqual([
      [4, 6],
      [11, 13],
    ]);
    ok({ type: "clip.trim", payload: { clips: [VOICE], edge: "start", delta: s(5) } });
    expect(onTimeline(store.project)).toEqual([
      [5, 6],
      [11, 13],
    ]);
    ok({ type: "clip.speed", payload: { clips: [VOICE], speed: 2 } });
    // The clip now plays from 5 s: source 5 to 20 s in 7.5 s.
    expect(onTimeline(store.project)).toEqual([
      [5, 5.5],
      [8, 9],
    ]);
    store.undo();
    store.undo();
    ok({ type: "clip.reverse", payload: { clips: [VOICE], reversed: true } });
    expect(onTimeline(store.project)).toEqual([
      [7, 9],
      [14, 16],
    ]);
  });

  it("is found inside a compound", () => {
    const { store, ok } = setup();
    ok({
      type: "compound.make",
      payload: { clips: [VOICE], sequence: id("sn"), clip: id("cw"), linked: false },
    });
    const voice = evaluateAudio(store.project, SEQ).voices.find((v) => v.id?.startsWith(id("cw")));
    if (!voice) throw new Error("no voice");
    expect(seconds(speechOnTimeline(voice, found))).toEqual([
      [4, 6],
      [11, 13],
    ]);
  });
});

describe("whose speech is looked for", () => {
  const found = (store: ProjectStore, voice: Parameters<typeof duckingVoices>[3]) =>
    duckingVoices(store.project, SEQ, [MUSIC], voice).map((v) => v.clip);

  it("is every other track's that sounds with the music, or the chosen track's or clips'", () => {
    const { store, ok } = setup();
    expect(found(store, { others: true })).toEqual([VOICE]);
    expect(found(store, { track: id("t1") })).toEqual([VOICE]);
    expect(found(store, { track: id("t2") })).toEqual([]);
    expect(found(store, { clips: [VOICE] })).toEqual([VOICE]);
    // The music is never its own voice.
    expect(found(store, { clips: [MUSIC] })).toEqual([]);
    ok({ type: "track.set", payload: { tracks: [id("t2")], solo: true } });
    expect(found(store, { others: true })).toEqual([VOICE]);
    ok({ type: "track.set", payload: { tracks: [id("t1")], muted: true } });
    expect(found(store, { others: true })).toEqual([]);
    ok({ type: "track.set", payload: { tracks: [id("t1")], muted: false } });
    // Nothing that plays only before or after the music.
    ok({ type: "clip.trim", payload: { clips: [VOICE], edge: "end", delta: s(-19) } });
    expect(found(store, { others: true })).toEqual([]);
  });

  it("is everything inside a chosen compound", () => {
    const { store, ok } = setup();
    ok({
      type: "compound.make",
      payload: { clips: [VOICE], sequence: id("sn"), clip: id("cw"), linked: false },
    });
    expect(found(store, { clips: [id("cw")] })).toHaveLength(1);
  });
});

describe("audio.duck and audio.unduck", () => {
  it("writes ordinary volume keyframes in one undo step, and undo restores the bytes", () => {
    const { store, duck, bytes, level, audio, ok } = setup();
    const before = bytes();
    duck();
    expect(store.undoLabels).toEqual(["Duck the clip"]);
    expect(audio().keys?.["gain"]).toHaveLength(8);
    expect([2, 3, 6, 7, 8, 10.5, 15].map((t) => level(t))).toEqual([0, -12, -12, -12, 0, -12, 0]);
    expect(level(7.25)).toBeCloseTo(-6, 6);
    // They are what the mix reads, and edit like any others.
    const voice = evaluateAudio(store.project, SEQ).voices.find((v) => v.clip === MUSIC);
    expect(voice?.gainKeys).toEqual(audio().keys?.["gain"]);
    ok({
      type: "keyframe.move",
      payload: { clip: MUSIC, component: "audio", fields: ["gain"], from: s(3), to: s(2.9) },
    });
    ok({
      type: "keyframe.remove",
      payload: { clips: [MUSIC], component: "audio", fields: ["gain"], time: s(2.7) },
    });
    while (store.undo().ok);
    expect(bytes()).toBe(before);
  });

  it("ducking again starts from the volume before, with the person's own keyframes", () => {
    const { store, ok, duck, level, audio, bytes } = setup();
    ok({
      type: "keyframe.add",
      payload: { clips: [MUSIC], component: "audio", fields: ["gain"], time: s(1) },
    });
    ok({
      type: "component.setMany",
      payload: { clips: [MUSIC], component: "audio", field: "gain", values: [-10], time: s(19) },
    });
    const own = bytes();
    const plain = [2, 5, 8, 11, 15].map((t) => level(t));
    duck();
    const once = bytes();
    expect(level(5)).toBeCloseTo((plain[1] as number) - 12, 4);
    expect(level(8)).toBeCloseTo(plain[2] as number, 4);
    duck();
    expect(bytes()).toBe(once);
    duck({ amount: 20 });
    expect(level(5)).toBeCloseTo((plain[1] as number) - 20, 4);
    expect(audio().unducked).toBe(0);
    ok({ type: "audio.unduck", payload: { clips: [MUSIC] } });
    expect(bytes()).toBe(own);
    expect(isDucked(store.project.sequences[0]?.tracks[1]?.clips[0] as Clip)).toBe(false);
  });

  it("splits and trims keep both volumes, so either half can be ducked again or restored", () => {
    const { store, ok, duck, level } = setup();
    duck();
    const times = [2, 2.8, 4, 7.2, 9.9, 11, 12.3, 18];
    const before = times.map((t) => level(t));
    ok({ type: "clip.split", payload: { clips: [MUSIC], t: s(6) } });
    const clips = () => store.project.sequences[0]?.tracks[1]?.clips as Clip[];
    const at = (t: number) =>
      level(t, clips().find((c) => c.start <= s(t) && s(t) < c.start + c.duration) as Clip);
    times.forEach((t, i) => expect(at(t)).toBeCloseTo(before[i] as number, 6));
    const right = clips()[1] as Clip;
    expect(isDucked(right)).toBe(true);
    ok({ type: "audio.unduck", payload: { clips: [right.id] } });
    expect([4, 7.2, 11].map(at)).toEqual([-12, 0, 0]);
  });

  it("refuses what cannot be ducked with a plain reason, and changes nothing", () => {
    const { store, ok, duck, bytes, music } = setup();
    const fails = (reason: RegExp, over: object = {}) => {
      const before = bytes();
      const result = store.dispatch({
        type: "audio.duck",
        payload: { clips: [MUSIC], speech, ...SHAPE, ...over },
      });
      expect(result.ok ? "" : result.error.message).toMatch(reason);
      expect(bytes()).toBe(before);
    };
    fails(/Nobody speaks/, { speech: [{ from: s(30), to: s(31) }] });
    fails(/Nobody speaks/, { speech: [] });
    ok({ type: "track.set", payload: { tracks: [id("t2")], locked: true } });
    fails(/locked/);
    store.undo();
    ok({
      type: "component.setMany",
      payload: { clips: [MUSIC], component: "audio", field: "enabled", values: [false] },
    });
    fails(/turned off/);
    store.undo();
    const looped = JSON.parse(JSON.stringify(music())) as Clip;
    (looped.components as object[]).push({
      type: "audio",
      gain: 0,
      keys: {
        gain: [
          { t: 0, v: 0, ease: "linear" },
          { t: SEC, v: -6, ease: "linear", after: "loop" },
        ],
      },
    });
    expect(duckProblem(looped)).toMatch(/repeat/);
    duck();
    expect(store.dispatch({ type: "audio.unduck", payload: { clips: [VOICE] } }).ok).toBe(false);
  });
});

describe("noise reduction in the project", () => {
  const profile = Array.from({ length: 77 }, () => -60);
  const NOISE = id("n1");
  const add = (target: object): Command => ({
    type: "audioEffect.add",
    payload: { target, type: "audioNoise", id: NOISE, profile, at: 0 },
  });

  it("is stored with its profile on clips, tracks and the master, and the mix gets it", () => {
    const { store, ok, bytes } = setup();
    const before = bytes();
    ok(add({ clips: [MUSIC] }));
    ok({
      ...add({ track: id("t2") }),
      payload: { ...(add({ track: id("t2") }).payload as object), id: id("n2") },
    });
    ok({
      ...add({ master: SEQ }),
      payload: { ...(add({ master: SEQ }).payload as object), id: id("n3") },
    });
    const graph = evaluateAudio(store.project, SEQ);
    const expected = {
      type: "audioNoise",
      enabled: true,
      values: { reduction: 12, sensitivity: 0 },
      profile,
    };
    expect(graph.voices.find((v) => v.clip === MUSIC)?.effects).toMatchObject([expected]);
    expect(graph.tracks[1]?.effects).toMatchObject([expected]);
    expect(graph.masterEffects).toMatchObject([expected]);
    ok({
      type: "audioEffect.set",
      payload: {
        target: { clips: [MUSIC] },
        id: NOISE,
        values: {},
        profile: profile.map(() => -50),
      },
    });
    expect(
      evaluateAudio(store.project, SEQ).voices.find((v) => v.clip === MUSIC)?.effects?.[0]?.profile,
    ).toEqual(profile.map(() => -50));
    while (store.undo().ok);
    expect(bytes()).toBe(before);
  });

  it("refuses a profile on another effect, or of another length", () => {
    const { store } = setup();
    const payload = { target: { clips: [MUSIC] }, id: NOISE, at: 0 };
    expect(
      store.dispatch({ type: "audioEffect.add", payload: { ...payload, type: "audioEq", profile } })
        .ok,
    ).toBe(false);
    expect(
      store.dispatch({
        type: "audioEffect.add",
        payload: { ...payload, type: "audioNoise", profile: [-60] },
      }).ok,
    ).toBe(false);
  });

  it("learns from exactly what reaches the node", () => {
    const { store, ok } = setup();
    const eq = (target: object, node: string) =>
      ok({ type: "audioEffect.add", payload: { target, type: "audioEq", id: id(node) } });
    eq({ clips: [MUSIC] }, "e1");
    ok({
      type: "audioEffect.add",
      payload: { target: { clips: [MUSIC] }, type: "audioNoise", id: NOISE, profile },
    });
    eq({ clips: [MUSIC] }, "e2");
    eq({ track: id("t2") }, "e3");
    eq({ master: SEQ }, "e4");
    const p = store.project;
    const ids = (chain?: { id: string }[]) => (chain ?? []).map((n) => n.id);
    // A node already there hears what comes before it; a new one goes first.
    const there = noiseSubject(p, { clip: MUSIC }, NOISE);
    expect(ids(there?.graph.voices[0]?.effects)).toEqual([id("e1")]);
    expect([there?.from, there?.to]).toEqual([s(1), s(19)]);
    expect(there?.graph.tracks[0]?.effects).toBeUndefined();
    expect(ids(noiseSubject(p, { clip: MUSIC }, null)?.graph.voices[0]?.effects)).toEqual([]);
    // A track hears its clips whole, and only them.
    const track = noiseSubject(p, { track: id("t2") }, null);
    expect(track?.graph.voices.map((v) => [v.clip, ids(v.effects).length])).toEqual([[MUSIC, 3]]);
    expect(ids(track?.graph.tracks[0]?.effects)).toEqual([]);
    expect(track?.graph.masterEffects).toBeUndefined();
    // The master hears everything.
    const master = noiseSubject(p, { master: SEQ }, null);
    expect(master?.graph.voices).toHaveLength(2);
    expect(ids(master?.graph.tracks[1]?.effects)).toEqual([id("e3")]);
    expect(ids(master?.graph.masterEffects)).toEqual([]);
  });
});
