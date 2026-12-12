import fc from "fast-check";
import { describe, expect, it } from "vitest";
import "./audio-commands";
import { evaluateAudio, audioSourcesHash } from "./evaluate-audio";
import { evaluateSequence, frameAt, graphHash } from "./evaluate";
import { captionSources } from "./caption-generate";
import { retimeOf } from "./reverse";
import "./reverse-command";
import "./compound-commands";
import "./editing-commands";
import "./sequence-commands";
import "./basic-commands";
import { isBeatMarker } from "./layout";
import { serialiseProject } from "./migrate";
import { CURRENT_VERSION, projectSchema, type Clip, type Project } from "./schema";
import { ProjectStore } from "./store";
import { checkTimeline, clipMarkerTimes } from "./timeline";

const id = (prefix: string) => prefix.padEnd(16, "0");
const SEC = 705_600_000;
const F = SEC / 30;
const SEQ = id("sq");
const A = id("ca");
/** A length that is no whole number of frames, as real files have. */
const LENGTH = 60 * SEC + 12_345;

const clip = (name: string, start: number, duration: number, extra: Partial<Clip> = {}) => ({
  id: id(name),
  media: id("mav"),
  start: start * SEC,
  duration: duration * SEC,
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
    magnetic: false,
    clips,
  });
  const linked = { type: "link", group: id("gr") };
  return projectSchema().parse({
    format: "renderly",
    version: CURRENT_VERSION,
    id: id("pr"),
    name: "Reverse",
    revision: 0,
    packs: [],
    media: [
      {
        id: id("mav"),
        name: "a.mp4",
        link: "handle",
        path: "a.mp4",
        fingerprint: { size: 1, modified: 1, head: "x" },
        duration: LENGTH,
        video: { width: 1920, height: 1080, fps: [30, 1], codec: "avc" },
        audio: { sampleRate: 48_000, channels: 2, codec: "aac" },
      },
    ],
    luts: [],
    fonts: [],
    sequences: [
      {
        id: SEQ,
        name: "Main",
        width: 1920,
        height: 1080,
        fps: [30, 1],
        sampleRate: 48_000,
        tracks: [
          track("tv", "video", [
            clip("ca", 0, 4, { in: 10 * SEC, components: [linked] as never }),
            clip("cb", 4, 2, { in: 2 * SEC }),
          ]),
          track("ta", "audio", [clip("cs", 0, 4, { in: 10 * SEC, components: [linked] as never })]),
        ],
        markers: [],
        background: { kind: "color", color: "#000000", blur: 0.5 },
        guides: [],
        motionBlur: { shutter: 180, samples: 8 },
      },
    ],
  });
}

const setup = () => {
  const store = new ProjectStore(project());
  const ok = (type: string, payload: unknown) => {
    const result = store.dispatch({ type, payload });
    if (!result.ok) throw new Error(`${type}: ${result.error.message}`);
  };
  const clips = () => store.project.sequences[0]!.tracks.flatMap((t) => t.clips);
  const graph = () => evaluateSequence(store.project, SEQ);
  /** The real source time the bottom layer shows at timeline time `t`. */
  const shown = (t: number) => {
    const layer = frameAt(graph(), t).layers[0]!;
    return layer.reverse === undefined ? layer.sourceTime : layer.reverse - layer.sourceTime;
  };
  return { store, ok, clips, graph, shown };
};

describe("clip.reverse", () => {
  it("plays the same footage from its end, with its linked sound, and back again exactly", () => {
    const { store, ok, clips, shown } = setup();
    const before = serialiseProject({ ...store.project, revision: 0 });
    ok("clip.reverse", { clips: [A], reversed: true });
    expect(shown(0)).toBe(14 * SEC);
    expect(shown(SEC)).toBe(13 * SEC);
    expect(shown(4 * SEC - F)).toBe(10 * SEC + F);
    const [a, b, sound] = clips();
    expect([a!.start, a!.duration]).toEqual([0, 4 * SEC]);
    expect(b!.components).toEqual([]);
    const voice = evaluateAudio(store.project, SEQ).voices.find((v) => v.clip === sound!.id)!;
    expect(voice.reverse! - voice.in).toBe(14 * SEC);
    expect(checkTimeline(store.project)).toEqual([]);
    ok("clip.reverse", { clips: [A], reversed: false });
    expect(serialiseProject({ ...store.project, revision: 0 })).toBe(before);
  });

  it("is one undo step and changes what the graph and the sound hash to", () => {
    const { store, ok, graph } = setup();
    const before = serialiseProject({ ...store.project, revision: 0 });
    const hashes = () => [
      graphHash(graph()),
      frameAt(graph(), 0).hash,
      audioSourcesHash(evaluateAudio(store.project, SEQ)),
    ];
    const was = hashes();
    ok("clip.reverse", { clips: [A], reversed: true });
    hashes().forEach((hash, i) => expect(hash).not.toBe(was[i]));
    store.undo();
    expect(hashes()).toEqual(was);
    expect(serialiseProject({ ...store.project, revision: 0 })).toBe(before);
  });

  it("keeps a speed curve's shape in playing order, and every picture through splits and trims", () => {
    const at = fc.integer({ min: 1, max: 119 });
    fc.assert(
      fc.property(fc.constantFrom(1, 0.25, 2, "curve" as const), at, at, (speed, cut, trim) => {
        const { store, ok, clips, shown } = setup();
        if (speed === "curve")
          ok("clip.speed", {
            clips: [A],
            curve: [
              { x: 0, v: 2 },
              { x: 0.5, v: 0.5 },
              { x: 1, v: 1 },
            ],
          });
        else if (speed !== 1) ok("clip.speed", { clips: [A], speed });
        ok("clip.reverse", { clips: [A], reversed: true });
        const first = clips()[0]!;
        const frames = Math.min(first.duration / F, 120);
        const pictures = Array.from({ length: frames }, (_, k) => shown(k * F));
        ok("clip.split", { clips: [A], t: (1 + (cut % (frames - 1))) * F });
        const kept = trim % frames;
        pictures.forEach((s, k) => expect(Math.abs(shown(k * F) - s)).toBeLessThanOrEqual(2));
        // Trimming the start shows the same pictures at the same times.
        const id0 = clips()[0]!;
        const by = Math.min(kept, id0.duration / F - 1);
        ok("clip.trim", { clips: [id0.id], edge: "start", delta: by * F });
        const now = clips().find((c) => c.id === id0.id)!;
        expect(Math.abs(shown(now.start) - pictures[by]!)).toBeLessThanOrEqual(3);
        expect(checkTimeline(store.project)).toEqual([]);
      }),
      { numRuns: 60 },
    );
  });

  it("stops trims at the file's two ends", () => {
    const { store, ok, clips, shown } = setup();
    ok("clip.reverse", { clips: [id("cb")], reversed: true });
    ok("clip.trim", { clips: [id("cb")], edge: "end", delta: 100 * SEC });
    const b = clips().find((c) => c.id === id("cb"))!;
    // It ran from 4 s back; its end can go on until the file's start.
    expect(b.duration).toBe(4 * SEC);
    expect(shown(b.start + b.duration - F)).toBe(F);
    expect(checkTimeline(store.project)).toEqual([]);
  });

  it("keeps clip markers on their pictures, and rejoins and freezes", () => {
    const { store, ok, clips, shown } = setup();
    ok("clipMarker.add", { clip: A, id: id("k1"), time: SEC });
    ok("clipMarker.add", { clip: A, id: id("k2"), time: 3 * SEC });
    const picture = shown(SEC);
    ok("clip.reverse", { clips: [A], reversed: true });
    const times = clipMarkerTimes(clips()[0]!);
    expect(times.map((m) => m.time)).toEqual([SEC, 3 * SEC]);
    expect(shown(times.find((m) => m.marker.id === id("k1"))!.time)).toBe(picture);
    const whole = serialiseProject({ ...store.project, revision: 0 });
    ok("clip.split", { clips: [A], t: 2 * SEC });
    ok("clip.join", { clips: [A] });
    expect(clips()[0]!.duration).toBe(4 * SEC);
    expect(JSON.parse(whole).sequences[0].tracks[0].clips[0].in).toBe(clips()[0]!.in);
    const still = shown(SEC);
    ok("clip.freeze", { clip: A, t: SEC, duration: SEC, id: id("cz") });
    expect(shown(SEC + 5 * F)).toBe(still);
  });

  it("refuses compounds, still frames and locked tracks, and the generic commands refuse it", () => {
    const { store, ok } = setup();
    const refused = (type: string, payload: unknown) => {
      const result = store.dispatch({ type, payload });
      return result.ok ? "ok" : result.error.code;
    };
    ok("clip.freeze", { clip: id("cb"), t: 4 * SEC, duration: SEC, id: id("cz") });
    expect(refused("clip.reverse", { clips: [id("cz")], reversed: true })).toBe("rejected");
    expect(
      refused("component.setMany", {
        clips: [A],
        component: "reverse",
        field: "x",
        value: 1,
      }),
    ).toBe("rejected");
    ok("compound.make", {
      clips: [id("cb")],
      sequence: id("sn"),
      clip: id("cc"),
      linked: false,
    });
    expect(refused("clip.reverse", { clips: [id("cc")], reversed: true })).toBe("rejected");
    ok("track.set", { tracks: [id("tv")], locked: true });
    expect(refused("clip.reverse", { clips: [A], reversed: true })).toBe("rejected");
  });

  it("carries on inside a compound, and leaves reversed speech uncaptioned", () => {
    const { store, ok, graph, shown } = setup();
    ok("clip.reverse", { clips: [A], reversed: true });
    const { skipped } = captionSources(store.project, SEQ, { kind: "sequence" });
    expect(skipped.filter((x) => x.reason === "reversed").length).toBeGreaterThan(0);
    const before = [0, SEC, 3 * SEC].map(shown);
    const hash = graphHash(graph());
    ok("compound.make", { clips: [A], sequence: id("sn"), clip: id("cc"), linked: false });
    expect([0, SEC, 3 * SEC].map(shown)).toEqual(before);
    expect(graphHash(graph())).not.toBe(hash);
  });
});

describe("the retime component", () => {
  it("is off by default, reaches the graph when set and is kept by a split", () => {
    const { ok, clips, graph } = setup();
    expect(retimeOf(clips()[0]!)).toBeUndefined();
    const hash = graphHash(graph());
    ok("component.setMany", {
      clips: [A],
      component: "retime",
      field: "interpolation",
      value: "flow",
    });
    expect(graph().layers[0]!.clips[0]!.retime).toEqual({ interpolation: "flow", shutter: 0 });
    expect(graphHash(graph())).not.toBe(hash);
    ok("clip.split", { clips: [A], t: SEC });
    expect(graph().layers[0]!.clips[1]!.retime).toEqual({ interpolation: "flow", shutter: 0 });
    ok("component.setMany", { clips: [A], component: "retime", field: "shutter", value: 180 });
    expect(frameAt(graph(), 0).layers[0]!.retime!.shutter).toBe(180);
  });
});

describe("edits at the end of a file (found by the fuzz test)", () => {
  const store = (clips: unknown[], magnetic: boolean) => {
    const p = project();
    const track = p.sequences[0]?.tracks[0];
    if (!track) throw new Error("no track");
    track.clips = clips as Clip[];
    track.magnetic = magnetic;
    return new ProjectStore(projectSchema().parse(p));
  };

  it("a new frame rate that shortens a clip leaves no gap on a magnetic track", () => {
    // 32 frames ending where the media does: 25.6 frames at 24 fps, whose nearest whole number
    // reads past the end, so the clip keeps 25 while the next one starts at 26.
    const media = project().media[0]?.duration ?? 0;
    const frames = 32;
    const s = store(
      [
        { ...clip("ca", 0, 0), duration: frames * F, in: media - frames * F },
        { ...clip("cb", 0, 1), start: frames * F },
      ],
      true,
    );
    for (const fps of [
      [24, 1],
      [25, 1],
      [60, 1],
    ] as [number, number][]) {
      const result = s.dispatch({ type: "sequence.set", payload: { sequence: SEQ, fps } });
      expect(result.ok).toBe(true);
      expect(checkTimeline(s.project)).toEqual([]);
    }
  });

  it("refuses a speed that leaves less than one frame of footage", () => {
    const media = project().media[0]?.duration ?? 0;
    const s = store([{ ...clip("ca", 0, 0), duration: F, in: media - F }], false);
    const result = s.dispatch({ type: "clip.speed", payload: { clips: [A], speed: 4 } });
    expect(result.ok).toBe(false);
    expect(checkTimeline(s.project)).toEqual([]);
  });
});

describe("with other slices", () => {
  it("keeps beat markers (S8.4) as beats on their own moments", () => {
    const { ok, clips } = setup();
    const of = () => clips().find((c) => c.id === A)?.markers ?? [];
    ok("clipMarker.setBeats", { clips: [{ clip: A, beats: [11 * SEC, 12 * SEC] }] });
    ok("clip.reverse", { clips: [A], reversed: true });
    expect(of().map((m) => [m.t, isBeatMarker(m)])).toEqual([
      [LENGTH - 12 * SEC, true],
      [LENGTH - 11 * SEC, true],
    ]);
    ok("clip.reverse", { clips: [A], reversed: false });
    expect(of().map((m) => [m.t, isBeatMarker(m)])).toEqual([
      [11 * SEC, true],
      [12 * SEC, true],
    ]);
  });
});
