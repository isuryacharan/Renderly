import { describe, expect, it } from "vitest";
import type { Clip, MediaItem, Project, Sequence } from "@renderly/core";
import { Jobs } from "@renderly/core";
import type { Prober } from "@renderly/media";
import type { AnalysisCache } from "@renderly/storage";
import { likelySource, SoundLevels, soundSources, soundValues, suggestedRange } from "./sound-keys";

const S = 705_600_000;
const clip = (id: string, start: number, duration: number, more: object = {}): Clip =>
  ({
    id,
    media: "song",
    start: start * S,
    duration: duration * S,
    in: 0,
    speed: 1,
    enabled: true,
    components: [],
    ...more,
  }) as unknown as Clip;
const item = (id: string, more: object = {}) =>
  ({
    id,
    name: `${id}.wav`,
    duration: 10 * S,
    audio: { streams: 2 },
    ...more,
  }) as unknown as MediaItem;
const sequence = (clips: Clip[]) =>
  ({ fps: [10, 1], tracks: [{ id: "t", clips }] }) as unknown as Sequence;
const project = (seq: Sequence, media = [item("song")]) =>
  ({ media, sequences: [seq] }) as unknown as Project;

describe("which sounds can lead", () => {
  it("offers readable clips with a sound of their own, in time order", () => {
    const clips = [
      clip("late", 5, 1, { components: [{ type: "audio", stream: 7 }] }),
      clip("early", 0, 1, { enabled: false }),
      clip("detached", 1, 1, { components: [{ type: "audio", enabled: false }] }),
      clip("frozen", 2, 1, { speed: 0 }),
      clip("silent", 3, 1, { media: "still" }),
      clip("offline", 4, 1, { media: "gone" }),
    ];
    const seq = sequence(clips);
    const all = project(seq, [item("song"), item("still", { audio: undefined }), item("gone")]);
    const found = soundSources(all, seq, (m) => m !== "gone");
    expect(found.map((s) => [s.clip.id, s.stream])).toEqual([
      ["early", 0],
      ["late", 1],
    ]);
  });

  it("suggests the sound heard longest over the clip, another clip's before its own", () => {
    const own = clip("own", 0, 10);
    const sources = [own, clip("short", 0, 1), clip("long", 2, 6), clip("after", 20, 9)].map(
      (c) => ({ clip: c, item: item("song"), stream: 0 }),
    );
    expect(likelySource(sources, own)?.clip.id).toBe("long");
    expect(likelySource(sources.slice(0, 1), own)?.clip.id).toBe("own");
    expect(likelySource([], own)).toBeUndefined();
  });
});

describe("the values to bake", () => {
  const sound = clip("sound", 1, 4);
  const seq = sequence([sound]);
  // A quiet second, then a loud one, and so on.
  const peaks = Uint8Array.from({ length: 2000 }, (_, i) => (Math.floor(i / 200) % 2 ? 200 : 100));
  const level = { low: 1, high: 3, follow: "level", smoothing: 0 } as const;

  it("covers the frames both play, from the quietest of the whole sound to its loudest", () => {
    const got = soundValues(project(seq), seq, sound, [clip("x", 1.5, 1)], { peaks }, level);
    expect(got).toEqual({ start: 1.5 * S, values: [1, 1, 1, 1, 1, 3, 3, 3, 3, 3] });
  });

  it("spans several clips, and gives nothing when they never meet the sound", () => {
    const over = [clip("x", 0, 2), clip("y", 4, 9)];
    const got = soundValues(project(seq), seq, sound, over, { peaks }, level);
    expect(got?.start).toBe(S);
    expect(got?.values).toHaveLength(40);
    expect(soundValues(project(seq), seq, sound, [clip("z", 5, 1)], { peaks }, level)).toBeNull();
  });

  it("pulses on beats", () => {
    const beats = { beats: [{ t: S, strength: 1 }], tempo: 0, clarity: 0 };
    const how = { low: 0, high: 1, follow: "beats", attack: 100, decay: 200 } as const;
    const got = soundValues(project(seq), seq, sound, [clip("x", 1.8, 0.6)], { beats }, how);
    expect(got?.values).toEqual([0, 0, 1, 0.5, 0, 0]);
  });
});

describe("the suggested range", () => {
  it("grows a scale, turns a rotation, dips a full opacity and raises a low one", () => {
    expect(suggestedRange("scale.x", 1, { min: 0 })).toEqual([1, 1.2]);
    expect(suggestedRange("rotation", 5, null)).toEqual([5, 15]);
    expect(suggestedRange("opacity", 1, { min: 0, max: 1 })).toEqual([0.5, 1]);
    expect(suggestedRange("fade", 0, { min: 0, max: 1 })).toEqual([0, 0.5]);
    expect(suggestedRange("style.size", 80, { min: 1 })).toEqual([80, 120]);
  });
});

describe("reading a sound's level", () => {
  const media = item("song", { duration: S });
  const file = new Blob() as File;
  function setup(end: (give: (n: number) => void) => void) {
    const kept = new Map<string, Uint8Array>();
    const cache = {
      getBytes: async (key: unknown) => kept.get(JSON.stringify(key)) ?? null,
      putBytes: async (key: unknown, bytes: Uint8Array) => {
        kept.set(JSON.stringify(key), bytes);
        return true;
      },
    } as unknown as AnalysisCache;
    let runs = 0;
    const prober = {
      peaks: (_file: Blob, onChunk: (c: { start: number; peaks: Uint8Array }) => void) => {
        runs++;
        let finish = () => {};
        const done = new Promise<void>((resolve) => (finish = resolve));
        onChunk({ start: 0, peaks: new Uint8Array(100).fill(5) });
        end(() => {
          onChunk({ start: 100, peaks: new Uint8Array(200).fill(9) });
          finish();
        });
        return { done, cancel: finish };
      },
      close: () => {},
    } as unknown as Prober;
    const jobs = new Jobs();
    return { levels: new SoundLevels(jobs, cache, () => prober), jobs, runs: () => runs };
  }

  it("computes a file's peaks once, as a job, and keeps them", async () => {
    const { levels, jobs, runs } = setup((finish) => finish(0));
    const first = await levels.peaks(media, 0, file);
    expect(first.ok && [first.value.length, first.value[99], first.value[199]]).toEqual([
      200, 5, 9,
    ]);
    expect(jobs.list().map((j) => [j.kind, j.state])).toEqual([["levels", "done"]]);
    expect(await levels.peaks(media, 0, file)).toEqual(first);
    expect(runs()).toBe(1);
  });

  it("keeps nothing of a cancelled one", async () => {
    const { levels, jobs, runs } = setup(() => {});
    const running = levels.peaks(media, 0, file);
    while (jobs.list().length === 0) await Promise.resolve();
    jobs.cancel((jobs.list()[0] as { id: number }).id);
    expect(await running).toEqual({ ok: false, reason: "cancelled" });
    void levels.peaks(media, 0, file);
    while (runs() < 2) await Promise.resolve();
    expect(runs()).toBe(2);
  });
});
