import { describe, expect, it } from "vitest";
import "./audio-commands";
import "./basic-commands";
import "./keyframe-commands";
import "./timeline-commands";
import type { Command } from "./commands";
import { audioGraphHash, audioSourcesHash, evaluateAudio } from "./evaluate-audio";
import { CURRENT_VERSION, projectSchema, type Clip, type Project, type Track } from "./schema";
import { ProjectStore } from "./store";
import { checkTimeline } from "./timeline";

const id = (prefix: string) => prefix.padEnd(16, "0");
const SEC = 705_600_000;
const s = (seconds: number) => Math.round(seconds * SEC);
const SEQ = id("sq");
const V1 = id("tv1");
const V2 = id("tv2");
const A1 = id("ta1");
const A2 = id("ta2");
const AV = id("mav"); // video with sound
const PIC = id("mpc"); // video without sound
const MUS = id("mms"); // sound only, two streams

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

const track = (
  trackId: string,
  kind: Track["kind"],
  clips: Clip[],
  extra: Partial<Track> = {},
) => ({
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

const media = (mediaId: string, video: boolean, audio: { streams: number } | null) => ({
  id: mediaId,
  name: `${mediaId}.mp4`,
  link: "handle",
  path: `${mediaId}.mp4`,
  fingerprint: { size: 1, modified: 1, head: "x" },
  duration: s(60),
  ...(video ? { video: { width: 1920, height: 1080, fps: [30, 1], codec: "avc" } } : {}),
  ...(audio ? { audio: { sampleRate: 48_000, channels: 2, codec: "aac", ...audio } } : {}),
});

/** V1: a [0,4) · V2: p [1,2) (no sound) · A1: m [2,6) from music · A2: empty. */
function project(): Project {
  return projectSchema().parse({
    format: "renderly",
    version: CURRENT_VERSION,
    id: id("pj"),
    name: "Audio",
    revision: 0,
    media: [
      media(AV, true, { streams: 1 }),
      media(PIC, true, null),
      media(MUS, false, { streams: 2 }),
    ],
    sequences: [
      {
        id: SEQ,
        name: "Main",
        width: 1920,
        height: 1080,
        fps: [30, 1],
        tracks: [
          track(V1, "video", [clip("a", 0, 4)]),
          track(V2, "video", [clip("p", 1, 1, { media: PIC })]),
          track(A1, "audio", [clip("m", 2, 4, { media: MUS })]),
          track(A2, "audio", []),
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
    expect(checkTimeline(store.project)).toEqual([]);
  };
  const fails = (command: Command) => {
    const result = store.dispatch(command);
    expect(result.ok).toBe(false);
    return result.ok ? undefined : result.error;
  };
  const clips = (trackId: string) =>
    store.project.sequences[0]?.tracks.find((t) => t.id === trackId)?.clips ?? [];
  const graph = () => evaluateAudio(store.project, SEQ);
  return { store, ok, fails, clips, graph };
}

const of = (clip: Clip | undefined, type: string) =>
  clip?.components.find((c) => (c as { type: string }).type === type) as
    Record<string, unknown> | undefined;

describe("evaluateAudio", () => {
  it("sounds video clips with sound and audio clips, in time order", () => {
    const graph = evaluateAudio(project(), SEQ);
    expect(graph.tracks.map((t) => t.id)).toEqual([V1, V2, A1, A2]);
    expect(graph.voices.map((v) => [v.clip, v.track, v.start, v.end])).toEqual([
      [id("ca"), 0, 0, s(4)],
      [id("cm"), 2, s(2), s(6)],
    ]);
    expect(graph.voices[0]).toMatchObject({ gain: 0, pan: 0, channels: "stereo", stream: 0 });
  });

  it("takes volume, pan, channels, stream and fades from the components", () => {
    const p = project();
    const music = p.sequences[0]?.tracks[2]?.clips[0];
    music?.components.push(
      { type: "audio", enabled: true, gain: -6, pan: 0.5, channels: "mono", stream: 1 },
      { type: "audioFade", in: s(1), out: s(10), inCurve: "sCurve", outCurve: "fast" },
    );
    const voice = evaluateAudio(p, SEQ).voices[1];
    expect(voice).toMatchObject({ gain: -6, pan: 0.5, channels: "mono", stream: 1 });
    // A fade cannot be longer than the clip.
    expect([voice?.fadeIn, voice?.fadeOut, voice?.fadeInCurve]).toEqual([s(1), s(4), "sCurve"]);
  });

  it("leaves out muted tracks, and everything but soloed tracks when one is soloed", () => {
    const { ok, graph } = setup();
    ok({ type: "track.set", payload: { tracks: [V1], muted: true } });
    expect(graph().voices.map((v) => v.clip)).toEqual([id("cm")]);
    ok({ type: "track.set", payload: { tracks: [V1], muted: false } });
    ok({ type: "track.set", payload: { tracks: [V1], solo: true } });
    expect(graph().voices.map((v) => v.clip)).toEqual([id("ca")]);
    expect(graph().tracks.map((t) => t.id)).toEqual([V1]);
  });

  it("leaves out disabled clips, freeze frames, and media that cannot be read", () => {
    const p = project();
    const a = p.sequences[0]?.tracks[0]?.clips[0];
    if (a) a.speed = 0;
    expect(evaluateAudio(p, SEQ).voices.map((v) => v.clip)).toEqual([id("cm")]);
    expect(evaluateAudio(project(), SEQ, { available: (m) => m !== MUS }).voices).toHaveLength(1);
  });

  it("gives voices at other speeds their timing and whether they keep their pitch", () => {
    const { ok, graph } = setup();
    expect(graph().voices.every((v) => v.timing === undefined)).toBe(true);
    ok({ type: "clip.speed", payload: { clips: [id("cm")], speed: 0.5, keepPitch: false } });
    const voice = graph().voices.find((v) => v.clip === id("cm"));
    expect(voice?.keepPitch).toBe(false);
    expect((voice?.timing?.span ?? 0) * 2).toBe(voice?.timing?.duration);
    expect(voice?.end).toBe((voice?.start ?? 0) + (voice?.timing?.duration ?? 0));
  });

  it("hashes sources apart from levels, so a level change keeps the decoded audio", () => {
    const { ok, graph } = setup();
    const before = graph();
    ok({
      type: "component.setMany",
      payload: { clips: [id("cm")], component: "audio", field: "gain", value: -12 },
    });
    expect(audioSourcesHash(graph())).toBe(audioSourcesHash(before));
    expect(audioGraphHash(graph())).not.toBe(audioGraphHash(before));
    ok({ type: "clip.move", payload: { clips: [id("cm")], delta: s(1) } });
    expect(audioSourcesHash(graph())).not.toBe(audioSourcesHash(before));
  });
});

describe("audio.detach and linked clips", () => {
  const detach = {
    type: "audio.detach",
    payload: { clips: [id("ca")], track: A2, ids: [id("cd")], groups: [id("g1")] },
  };

  it("moves a video clip's sound to an audio clip, linked to it", () => {
    const { ok, clips, graph } = setup();
    ok(detach);
    const detached = clips(A2)[0];
    expect([detached?.media, detached?.start, detached?.duration, detached?.in]).toEqual([
      AV,
      0,
      s(4),
      0,
    ]);
    expect(of(clips(V1)[0], "audio")?.["enabled"]).toBe(false);
    expect(of(clips(V1)[0], "link")?.["group"]).toBe(id("g1"));
    expect(of(detached, "link")?.["group"]).toBe(id("g1"));
    // The sound now comes from A2 only.
    expect(graph().voices.map((v) => v.clip)).toEqual([id("cd"), id("cm")]);
  });

  it("refuses clips without sound, a busy or wrong track, and a second detach", () => {
    const { ok, fails } = setup();
    const noSound = { ...detach.payload, clips: [id("cp")] };
    expect(fails({ type: "audio.detach", payload: noSound })?.code).toBe("rejected");
    const busy = { ...detach.payload, track: A1 };
    expect(fails({ type: "audio.detach", payload: busy })?.code).toBe("rejected");
    const video = { ...detach.payload, track: V2 };
    expect(fails({ type: "audio.detach", payload: video })?.code).toBe("rejected");
    ok(detach);
    const again = { ...detach.payload, ids: [id("ce")], track: A2 };
    expect(fails({ type: "audio.detach", payload: again })?.code).toBe("rejected");
  });

  it("moves, trims, splits and deletes linked clips together, unless told not to", () => {
    const { ok, clips } = setup();
    ok(detach);
    ok({ type: "clip.move", payload: { clips: [id("ca")], delta: s(1) } });
    expect([clips(V1)[0]?.start, clips(A2)[0]?.start]).toEqual([s(1), s(1)]);
    // A track move takes only the clip named: its sound stays on A2.
    ok({ type: "clip.move", payload: { clips: [id("ca")], delta: 0, tracks: 1 } });
    expect([clips(V2).some((c) => c.id === id("ca")), clips(A2)[0]?.id]).toEqual([true, id("cd")]);
    ok({ type: "clip.trim", payload: { clips: [id("cd")], edge: "end", delta: s(-1) } });
    expect(clips(A2)[0]?.duration).toBe(s(3));
    ok({ type: "clip.split", payload: { clips: [id("cd")], t: s(2) } });
    const [left, right] = clips(A2);
    const videoRight = clips(V2).find((c) => c.start === s(2));
    expect(videoRight).toBeDefined();
    // The right halves are linked to each other, not to the left halves.
    expect(of(right, "link")?.["group"]).toBe(of(videoRight, "link")?.["group"]);
    expect(of(right, "link")?.["group"]).not.toBe(of(left, "link")?.["group"]);
    ok({ type: "clip.move", payload: { clips: [id("cd")], delta: s(1), linked: false } });
    expect(clips(A2)[0]?.start).toBe(s(2));
    ok({ type: "clip.delete", payload: { clips: [id("cd")] } });
    expect(clips(V2).some((c) => c.id === id("ca"))).toBe(false);
  });

  it("links and unlinks clips", () => {
    const { ok, fails, clips } = setup();
    ok({ type: "clip.link", payload: { clips: [id("ca"), id("cm")], group: id("g2") } });
    ok({ type: "clip.move", payload: { clips: [id("cm")], delta: s(1) } });
    expect(clips(V1)[0]?.start).toBe(s(1));
    ok({ type: "clip.unlink", payload: { clips: [id("ca"), id("cm")] } });
    ok({ type: "clip.move", payload: { clips: [id("cm")], delta: s(1) } });
    expect(clips(V1)[0]?.start).toBe(s(1));
    expect(fails({ type: "clip.unlink", payload: { clips: [id("ca")] } })?.code).toBe("rejected");
  });
});

describe("audio.crossfade", () => {
  it("fades the earlier clip out and the later in over their overlap, equal power", () => {
    const { ok, fails, clips } = setup();
    // a [0,4) on V1 and m [2,6) on A1 overlap for 2 s.
    ok({ type: "audio.crossfade", payload: { clips: [id("cm"), id("ca")] } });
    expect(of(clips(V1)[0], "audioFade")).toMatchObject({ out: s(2), outCurve: "equalPower" });
    expect(of(clips(A1)[0], "audioFade")).toMatchObject({ in: s(2), inCurve: "equalPower" });
    ok({ type: "clip.move", payload: { clips: [id("cm")], delta: s(10) } });
    const apart = { clips: [id("ca"), id("cm")] };
    expect(fails({ type: "audio.crossfade", payload: apart })?.code).toBe("rejected");
  });
});

describe("volume and pan keyframes", () => {
  it("animate through the generic keyframe commands", () => {
    const { ok, graph } = setup();
    ok({
      type: "keyframe.add",
      payload: { clips: [id("cm")], component: "audio", fields: ["gain"], time: s(2) },
    });
    ok({
      type: "component.setMany",
      payload: { clips: [id("cm")], component: "audio", field: "gain", value: -20, time: s(4) },
    });
    const voice = graph().voices.find((v) => v.clip === id("cm"));
    expect(voice?.gainKeys?.map((k) => [k.t, k.v])).toEqual([
      [0, 0],
      [s(2), -20],
    ]);
  });
});

describe("moving onto a linked partner's track", () => {
  it("is refused when the clips would overlap, found by the timeline fuzz test", () => {
    const { ok, fails } = setup();
    // a [0,4) on V1 and p [1,2) on V2, linked: moving a down onto V2 would cover p.
    ok({ type: "clip.link", payload: { clips: [id("ca"), id("cp")], group: id("g3") } });
    expect(
      fails({ type: "clip.move", payload: { clips: [id("ca")], delta: 0, tracks: 1 } })?.code,
    ).toBe("rejected");
  });
});
