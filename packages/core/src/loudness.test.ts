import { describe, expect, it } from "vitest";
import "./audio-commands";
import "./basic-commands";
import "./editing-commands";
import "./keyframe-commands";
import "./timeline-commands";
import type { Command } from "./commands";
import { audioGraphHash, audioSourcesHash, evaluateAudio } from "./evaluate-audio";
import {
  clipLoudness,
  clipSubject,
  LOUDNESS_PRESETS,
  masterSubject,
  normalisationGain,
} from "./loudness";
import { upgrade24to25 } from "./migrate";
import { CURRENT_VERSION, projectSchema, type Clip, type Project } from "./schema";
import { ProjectStore } from "./store";

const id = (prefix: string) => prefix.padEnd(16, "0");
const SEC = 705_600_000;
const s = (seconds: number) => Math.round(seconds * SEC);
const SEQ = id("sq");
const V1 = id("tv1");
const A1 = id("ta1");
const AV = id("mav");
const MUS = id("mms");

const clip = (name: string, start: number, duration: number, extra: Partial<Clip> = {}): Clip => ({
  id: id(`c${name}`),
  media: AV,
  start: s(start),
  duration: s(duration),
  in: 0,
  speed: 1,
  enabled: true,
  components: [],
  ...extra,
});

const track = (trackId: string, kind: "video" | "audio", clips: Clip[], extra = {}) => ({
  id: trackId,
  kind,
  name: "",
  locked: false,
  hidden: false,
  muted: false,
  solo: false,
  magnetic: false,
  clips,
  ...extra,
});

const media = (mediaId: string, video: boolean) => ({
  id: mediaId,
  name: `${mediaId}.mp4`,
  link: "handle",
  path: `${mediaId}.mp4`,
  fingerprint: { size: 1, modified: 1, head: "x" },
  duration: s(60),
  ...(video ? { video: { width: 1920, height: 1080, fps: [30, 1], codec: "avc" } } : {}),
  audio: { sampleRate: 48_000, channels: 2, codec: "aac", streams: 1 },
});

/** V1: a [0,4) with sound · A1: m [2,6), music, muted when asked. */
function project(muted = false): Project {
  return projectSchema().parse({
    format: "renderly",
    version: CURRENT_VERSION,
    id: id("pj"),
    name: "Loudness",
    revision: 0,
    media: [media(AV, true), media(MUS, false)],
    sequences: [
      {
        id: SEQ,
        name: "Main",
        width: 1920,
        height: 1080,
        fps: [30, 1],
        tracks: [
          track(V1, "video", [clip("a", 0, 4)]),
          track(A1, "audio", [clip("m", 2, 4, { media: MUS })], { muted }),
        ],
      },
    ],
  }) as Project;
}

function setup(muted = false) {
  const store = new ProjectStore(project(muted));
  const ok = (command: Command) => {
    const result = store.dispatch(command);
    if (!result.ok) throw new Error(JSON.stringify(result.error));
  };
  const fails = (command: Command) => {
    const result = store.dispatch(command);
    expect(result.ok).toBe(false);
    return result.ok ? undefined : result.error;
  };
  const clipOf = (name: string) =>
    store.project.sequences[0]?.tracks.flatMap((t) => t.clips).find((c) => c.id === id(`c${name}`));
  return { store, ok, fails, clipOf };
}

describe("normalisationGain", () => {
  it("brings the measured loudness to the target", () => {
    expect(normalisationGain(-20, -10, -14, -1)).toBe(6);
    expect(normalisationGain(-9.5, -3, -16, -1)).toBe(-6.5);
  });

  it("stops at the true-peak ceiling", () => {
    // +6 dB would put a -4 dBTP peak at +2; the ceiling of -1 allows +3.
    expect(normalisationGain(-20, -4, -14, -1)).toBe(3);
  });

  it("stays within ±60 dB and rounds to a thousandth", () => {
    expect(normalisationGain(-69, -120, 0, 0)).toBe(60);
    expect(normalisationGain(-16.12345, -20, -16, -1)).toBe(0.123);
  });

  it("has the three presets", () => {
    expect(LOUDNESS_PRESETS.map((p) => p.target)).toEqual([-14, -16, -23]);
  });
});

describe("loudness commands", () => {
  it("normalise clips in one undo step, under the volume", () => {
    const { store, ok, clipOf } = setup();
    ok({
      type: "loudness.normalizeClips",
      payload: {
        clips: [
          { clip: id("ca"), measured: -20, truePeak: -6, range: 4 },
          { clip: id("cm"), measured: -10, truePeak: -1 },
        ],
        target: -16,
        ceiling: -1,
      },
    });
    expect(clipLoudness(clipOf("a") as Clip)).toMatchObject({ gain: 4, measured: -20, range: 4 });
    expect(clipLoudness(clipOf("m") as Clip)).toMatchObject({ gain: -6, target: -16 });
    const voices = evaluateAudio(store.project, SEQ).voices;
    expect(voices.map((v) => v.trim)).toEqual([4, -6]);
    store.undo();
    expect(clipLoudness(clipOf("a") as Clip)).toBeNull();
    expect(evaluateAudio(store.project, SEQ).voices.map((v) => v.trim)).toEqual([
      undefined,
      undefined,
    ]);
  });

  it("normalise the master; the graph carries its gain and its hash changes, not the sources'", () => {
    const { store, ok } = setup();
    const before = evaluateAudio(store.project, SEQ);
    ok({
      type: "loudness.normalizeMaster",
      payload: { sequence: SEQ, measured: -18.5, truePeak: -3, range: 7, target: -14, ceiling: -1 },
    });
    expect(store.project.sequences[0]?.loudness).toEqual({
      gain: 2,
      target: -14,
      ceiling: -1,
      measured: -18.5,
      truePeak: -3,
      range: 7,
    });
    const after = evaluateAudio(store.project, SEQ);
    expect(after.master).toBe(2);
    expect(audioGraphHash(after)).not.toBe(audioGraphHash(before));
    expect(audioSourcesHash(after)).toBe(audioSourcesHash(before));
    // Measuring the master leaves its own gain out but keeps the clips'.
    expect(evaluateAudio(store.project, SEQ, { loudness: "clips" }).master).toBeUndefined();
  });

  it("clear takes clips' and the master's off", () => {
    const { store, ok, clipOf } = setup();
    ok({
      type: "loudness.normalizeClips",
      payload: {
        clips: [{ clip: id("ca"), measured: -20, truePeak: -6 }],
        target: -16,
        ceiling: -1,
      },
    });
    ok({
      type: "loudness.normalizeMaster",
      payload: { sequence: SEQ, measured: -18, truePeak: -3, target: -14, ceiling: -1 },
    });
    ok({ type: "loudness.clear", payload: { sequence: SEQ, clips: [id("ca")], master: true } });
    expect(clipLoudness(clipOf("a") as Clip)).toBeNull();
    expect(store.project.sequences[0]?.loudness).toBeUndefined();
  });

  it("refuses silence, locked tracks, nothing to clear and the generic commands", () => {
    const { store, ok, fails } = setup();
    // Under the absolute gate there is no loudness to normalise.
    fails({
      type: "loudness.normalizeClips",
      payload: {
        clips: [{ clip: id("ca"), measured: -80, truePeak: -60 }],
        target: -16,
        ceiling: -1,
      },
    });
    fails({ type: "loudness.clear", payload: { sequence: SEQ } });
    ok({
      type: "loudness.normalizeClips",
      payload: {
        clips: [{ clip: id("ca"), measured: -20, truePeak: -6 }],
        target: -16,
        ceiling: -1,
      },
    });
    expect(
      fails({
        type: "component.setMany",
        payload: { clips: [id("ca")], component: "loudness", field: "gain", value: 12 },
      })?.message,
    ).toMatch(/loudness commands/);
    fails({ type: "component.reset", payload: { clips: [id("ca")], component: "loudness" } });
    fails({
      type: "keyframe.add",
      payload: { clips: [id("ca")], component: "loudness", fields: ["gain"], time: 0 },
    });
    fails({
      type: "clip.pasteAttributes",
      payload: { clips: [id("cm")], components: [{ type: "loudness", gain: 3 }] },
    });
    ok({ type: "track.set", payload: { tracks: [V1], locked: true } });
    fails({
      type: "loudness.normalizeClips",
      payload: {
        clips: [{ clip: id("ca"), measured: -20, truePeak: -6 }],
        target: -14,
        ceiling: -1,
      },
    });
    expect(store.project.sequences[0]?.loudness).toBeUndefined();
  });

  it("keeps the normalisation on both halves of a split", () => {
    const { ok, store } = setup();
    ok({
      type: "loudness.normalizeClips",
      payload: {
        clips: [{ clip: id("ca"), measured: -20, truePeak: -6 }],
        target: -16,
        ceiling: -1,
      },
    });
    ok({ type: "clip.split", payload: { clips: [id("ca")], t: s(1) } });
    const trims = evaluateAudio(store.project, SEQ)
      .voices.filter((v) => v.track === 0)
      .map((v) => v.trim);
    expect(trims).toEqual([4, 4]);
  });
});

describe("what is measured", () => {
  it("a clip alone at 0 dB, without its volume, pan, fades or normalisation, even when muted", () => {
    const { store, ok } = setup(true);
    ok({
      type: "component.setMany",
      payload: { clips: [id("cm")], component: "audio", field: "gain", value: -12 },
    });
    ok({
      type: "component.setMany",
      payload: { clips: [id("cm")], component: "audioFade", field: "in", value: s(1) },
    });
    ok({
      type: "loudness.normalizeClips",
      payload: {
        clips: [{ clip: id("cm"), measured: -20, truePeak: -6 }],
        target: -16,
        ceiling: -1,
      },
    });
    // Muted: it does not play.
    expect(evaluateAudio(store.project, SEQ).voices.map((v) => v.clip)).toEqual([id("ca")]);
    const subject = clipSubject(store.project, SEQ, id("cm"));
    expect(subject?.from).toBe(s(2));
    expect(subject?.to).toBe(s(6));
    expect(subject?.graph.voices).toHaveLength(1);
    expect(subject?.graph.voices[0]).toMatchObject({
      clip: id("cm"),
      track: 0,
      gain: 0,
      pan: 0,
      fadeIn: 0,
      fadeOut: 0,
    });
    expect(subject?.graph.voices[0]?.trim).toBeUndefined();
    expect(subject?.graph.voices[0]?.gainKeys).toBeUndefined();
  });

  it("no subject for a clip without sound", () => {
    const { store, ok } = setup();
    ok({
      type: "component.setMany",
      payload: { clips: [id("ca")], component: "audio", field: "enabled", value: false },
    });
    expect(clipSubject(store.project, SEQ, id("ca"))).toBeNull();
  });

  it("the master over its marked range, with the clips' normalisations", () => {
    const { store, ok } = setup();
    ok({
      type: "loudness.normalizeClips",
      payload: {
        clips: [{ clip: id("ca"), measured: -20, truePeak: -6 }],
        target: -16,
        ceiling: -1,
      },
    });
    ok({
      type: "loudness.normalizeMaster",
      payload: { sequence: SEQ, measured: -18, truePeak: -3, target: -14, ceiling: -1 },
    });
    ok({ type: "sequence.mark", payload: { sequence: SEQ, in: s(1), out: s(5) } });
    const subject = masterSubject(store.project, SEQ);
    expect([subject.from, subject.to]).toEqual([s(1), s(5)]);
    expect(subject.graph.master).toBeUndefined();
    expect(subject.graph.voices[0]?.trim).toBe(4);
  });
});

describe("24 → 25", () => {
  it("changes nothing stored", () => {
    const document = { format: "renderly", version: 24, sequences: [{ id: SEQ }] };
    const before = JSON.stringify(document);
    expect(upgrade24to25(document)).toEqual(document);
    expect(JSON.stringify(document)).toBe(before);
  });
});
