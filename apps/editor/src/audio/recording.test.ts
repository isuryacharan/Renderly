import { createId, newProject, ProjectStore, ViewStore, type Clip } from "@renderly/core";
import { Jobs } from "@renderly/core";
import type { BeatAnalysis } from "@renderly/audio";
import { AnalysisCache, type FinishedTake } from "@renderly/storage";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MediaStatus } from "../editor/media-status";
import { Beats, beatsInClip } from "./beats";
import { landTake, roomyTrack, takePlacement } from "./voice-over-landing";

vi.mock("@renderly/audio", () => ({
  BEATS_MODEL: { id: "renderly-beats", revision: "1" },
  createBeatFinder: () => {
    throw new Error("given by the test");
  },
}));

const SEC = 705_600_000;
const FRAME = SEC / 30;
const RATE = 48_000;

const store = () => new ProjectStore(newProject("Voice"));
const take = (over: Partial<FinishedTake["info"]> = {}, frames = 5 * RATE): FinishedTake => ({
  info: {
    version: 1,
    id: "t",
    name: "Voice-over 1",
    rate: RATE,
    sequence: "",
    at: 2 * SEC,
    offset: RATE / 2,
    ...over,
  },
  path: "media/Voice-over 1.wav",
  file: new File([new Uint8Array(100)], "Voice-over 1.wav", { lastModified: 7 }),
  frames,
});

describe("placing a take", () => {
  it("starts at the playhead with the lead-in and the delays before it in the file", () => {
    expect(
      takePlacement({ at: 2 * SEC, offset: 24_000, frames: 5 * RATE, rate: RATE }, [30, 1]),
    ).toEqual({
      start: 2 * SEC,
      duration: 4.5 * SEC,
      in: 0.5 * SEC,
    });
  });

  it("keeps the sound in place when the start is rounded to a frame, and ends on one", () => {
    const at = 2 * SEC + FRAME * 0.25;
    const p = takePlacement({ at, offset: 24_000, frames: 5 * RATE + 100, rate: RATE }, [30, 1]);
    expect(p?.start).toBe(2 * SEC);
    // Source time `in` plays at `start`; the sample for `at` must still play at `at`.
    expect((p?.in as number) + (at - 2 * SEC)).toBe(0.5 * SEC);
    expect((p?.duration as number) % FRAME).toBe(0);
  });

  it("starts late rather than before the file when the delay is over-corrected", () => {
    const p = takePlacement({ at: SEC, offset: -2_400, frames: RATE, rate: RATE }, [30, 1]);
    expect(p).toEqual({ start: SEC + 2 * FRAME, duration: 29 * FRAME, in: 2 * FRAME - 0.05 * SEC });
    expect(takePlacement({ at: 0, offset: RATE, frames: RATE, rate: RATE }, [30, 1])).toBeNull();
  });
});

describe("landing a take", () => {
  it("adds the file, a Voice-over track and the clip in one undo step", async () => {
    const s = store();
    const sequence = s.project.sequences[0]?.id as string;
    const before = JSON.stringify({ ...s.project, revision: 0 });
    const landed = await landTake(s, take({ sequence }), 100);
    expect(landed.ok).toBe(true);
    const track = s.project.sequences[0]?.tracks.at(-1);
    expect(track).toMatchObject({ kind: "audio", name: "Voice-over", magnetic: false });
    expect(track?.clips[0]).toMatchObject({ start: 2 * SEC, in: 0.6 * SEC });
    expect(s.project.media[0]).toMatchObject({ link: "copy", path: "media/Voice-over 1.wav" });
    expect(s.undoLabels).toEqual(["Record voice-over"]);
    // A second take elsewhere goes on the same track; one over the first gets its own.
    await landTake(s, take({ sequence, at: 20 * SEC }));
    expect(s.project.sequences[0]?.tracks.filter((x) => x.kind === "audio")).toHaveLength(1);
    await landTake(s, take({ sequence, at: 4 * SEC }));
    expect(s.project.sequences[0]?.tracks.filter((x) => x.kind === "audio")).toHaveLength(2);
    expect(track?.clips[0]).toEqual(
      s.project.sequences[0]?.tracks.find((x) => x.id === track?.id)?.clips[0],
    );
    for (let i = 0; i < 3; i++) s.undo();
    expect(JSON.stringify({ ...s.project, revision: 0 })).toBe(before);
  });

  it("leaves other tracks' clips, locked tracks and music alone", () => {
    const s = store();
    const sequence = s.project.sequences[0]?.id as string;
    const [music, locked, free] = [createId(), createId(), createId()] as const;
    for (const id of [music, locked, free])
      s.dispatch({ type: "track.add", payload: { sequence, id, kind: "audio" } });
    s.dispatch({ type: "track.set", payload: { tracks: [locked], locked: true } });
    const seq = structuredClone(s.project.sequences[0]!);
    seq.tracks.find((t) => t.id === music)!.clips.push({ start: 0, duration: SEC } as Clip);
    expect(roomyTrack(seq, 5 * SEC, 6 * SEC)).toBe(free);
  });

  it("keeps the recording in the media when its sequence is gone", async () => {
    const s = store();
    expect(await landTake(s, take({ sequence: createId() }))).toMatchObject({
      ok: true,
      clip: null,
    });
    expect(s.project.media).toHaveLength(1);
  });
});

describe("beats of clips", () => {
  const analysis: BeatAnalysis = {
    beats: [0.5, 1, 1.5, 2, 2.5, 3].map((s) => ({ t: s * SEC, strength: 1 })),
    tempo: 120,
    clarity: 0.9,
  };
  let s: ProjectStore;
  let beats: Beats;
  let runs: number;
  let answer: () => Promise<unknown>;
  const view = new ViewStore({ sequence: null });
  const [media, a, b] = [createId(), createId(), createId()] as const;

  beforeEach(() => {
    s = store();
    runs = 0;
    answer = async () => ({ ok: true, value: analysis });
    const sequence = s.project.sequences[0]?.id as string;
    const track = createId();
    for (const command of [
      {
        type: "media.import",
        payload: {
          items: [
            {
              id: media,
              name: "song.wav",
              link: "copy",
              path: "media/song.wav",
              fingerprint: { size: 1, modified: 1, head: "x" },
              duration: 10 * SEC,
              audio: { sampleRate: RATE, channels: 2, codec: "pcm-s16", streams: 1 },
            },
          ],
        },
      },
      { type: "track.add", payload: { sequence, id: track, kind: "audio" } },
      {
        type: "clip.add",
        payload: {
          track,
          clips: [
            { id: a, media, start: 0, duration: 2 * SEC },
            { id: b, media, start: 5 * SEC, duration: SEC, in: 2 * SEC },
          ],
        },
      },
    ])
      expect(s.dispatch(command).ok).toBe(true);
    const status = new MediaStatus();
    status.set(media, { status: "online", file: new File([], "song.wav") });
    view.set({ sequence, selection: [a, b] });
    const kept = new Map<string, unknown>();
    const cache = {
      remember: async (key: unknown, compute: () => Promise<unknown>) => {
        const id = JSON.stringify(key);
        if (!kept.has(id)) kept.set(id, await compute());
        return kept.get(id);
      },
    } as unknown as AnalysisCache;
    beats = new Beats(s, view, status, new Jobs(), cache, () => ({
      find: () => {
        runs++;
        return { done: answer() as never, cancel: () => undefined };
      },
      findSpeech: () => ({ done: answer() as never, cancel: () => undefined }),
      close: () => undefined,
    }));
  });
  const clip = (id: string) =>
    s.project.sequences[0]?.tracks.flatMap((t) => t.clips).find((c) => c.id === id) as Clip;

  it("marks the beats each clip plays, in one step, finding each file's beats once", async () => {
    const steps = s.undoLabels.length;
    expect(await beats.mark()).toEqual({
      ok: true,
      message: "5 beats marked, at about 120 beats a minute.",
    });
    expect(clip(a).markers?.map((m) => m.t / SEC)).toEqual([0.5, 1, 1.5]);
    expect(clip(b).markers?.map((m) => m.t / SEC)).toEqual([2, 2.5]);
    expect(s.undoLabels.length).toBe(steps + 1);
    await beats.mark();
    expect(runs).toBe(1);
  });

  it("follows a clip's speed: its source span is what it plays", () => {
    expect(beatsInClip({ ...clip(a), speed: 1.5 }, analysis).length).toBe(5);
  });

  it("counts a reversed clip's beats back from the end of its file (S9.5)", () => {
    const length = 10 * SEC;
    const forwards = beatsInClip({ ...clip(a), in: 0, duration: length, speed: 1 }, analysis);
    const backwards = beatsInClip(
      { ...clip(a), in: 0, duration: length, speed: 1 },
      analysis,
      length,
    );
    expect(forwards.length).toBeGreaterThan(0);
    expect(backwards).toEqual(forwards.map((time) => length - time).reverse());
  });

  it("says when there is no beat, when it failed, and nothing after a cancel", async () => {
    answer = async () => ({ ok: true, value: { beats: [], tempo: 0, clarity: 0.1 } });
    expect(await beats.mark()).toEqual({
      ok: false,
      message: "No steady beat was found in this sound.",
    });
    expect(clip(a).markers).toBeUndefined();
    const fresh = async (result: unknown) => {
      answer = async () => result;
      const again = new Beats(
        s,
        view,
        Object.assign(new MediaStatus(), {
          get: () => ({ status: "online", file: new File([], "song.wav") }),
        }),
        new Jobs(),
        { remember: (_: unknown, f: () => Promise<unknown>) => f() } as unknown as AnalysisCache,
        () => ({
          find: () => ({ done: answer() as never, cancel: () => undefined }),
          findSpeech: () => ({ done: answer() as never, cancel: () => undefined }),
          close() {},
        }),
      );
      return again.mark();
    };
    expect(await fresh({ ok: false, reason: "cancelled" })).toEqual({ ok: false, message: "" });
    expect(await fresh({ ok: false, reason: "failed", message: "broken" })).toEqual({
      ok: false,
      message: "The beats could not be found: broken",
    });
  });
});
