import { Jobs, newProject, ProjectStore, ViewStore, type Clip } from "@renderly/core";
import type { SpeechAnalysis } from "@renderly/audio";
import type { AnalysisCache } from "@renderly/storage";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MediaStatus } from "../editor/media-status";
import type { Exports } from "../export/exports";
import { DUCK_DEFAULTS, Ducking, readShape } from "./ducking";
import { NoiseReduction } from "./noise";

vi.mock("@renderly/audio", () => ({
  SPEECH_MODEL: { id: "renderly-speech-activity", revision: "1" },
  createBeatFinder: () => {
    throw new Error("given by the test");
  },
}));

const SEC = 705_600_000;
const id = (name: string) => name.padEnd(16, "0");
const [VOICE, MUSIC, OTHER] = [id("cv"), id("cm"), id("cx")];

let store: ProjectStore;
let view: ViewStore;
let status: MediaStatus;
let kept: Map<string, unknown>;
let answer: (file: string) => Promise<unknown>;
let looked: string[];

const gain = (clip: string) =>
  (
    store.project.sequences[0]?.tracks
      .flatMap((x) => x.clips)
      .find((c: Clip) => c.id === clip)
      ?.components.find((c) => (c as { type: string }).type === "audio") as
      { keys?: { gain?: { t: number; v: number }[] } } | undefined
  )?.keys?.gain?.map((k) => [k.t / SEC, k.v]);

const make = () =>
  new Ducking(
    store,
    view,
    status,
    new Jobs(),
    {
      remember: async (key: unknown, compute: () => Promise<unknown>) => {
        const at = JSON.stringify(key);
        if (!kept.has(at)) kept.set(at, await compute());
        return kept.get(at);
      },
    } as unknown as AnalysisCache,
    () => ({
      findSpeech: (file) => {
        looked.push((file as File).name);
        return { done: answer((file as File).name) as never, cancel: () => undefined };
      },
      close: () => undefined,
    }),
  );

beforeEach(() => {
  store = new ProjectStore(newProject("Ducking"));
  view = new ViewStore();
  status = new MediaStatus();
  kept = new Map();
  looked = [];
  const spans: SpeechAnalysis = { spans: [{ from: 4 * SEC, to: 6 * SEC }] };
  answer = async (file) => ({ ok: true, value: file === "voice.wav" ? spans : { spans: [] } });
  const sequence = store.project.sequences[0]?.id as string;
  const files = { voice: id("mv"), music: id("mm"), other: id("mx") };
  for (const [name, media] of Object.entries(files)) {
    const result = store.dispatch({
      type: "media.import",
      payload: {
        items: [
          {
            id: media,
            name: `${name}.wav`,
            link: "handle",
            path: `${name}.wav`,
            fingerprint: { size: 1, modified: 1, head: name },
            duration: 60 * SEC,
            audio: { sampleRate: 48_000, channels: 2, codec: "pcm", streams: 1 },
          },
        ],
      },
    });
    if (!result.ok) throw new Error(result.error.message);
    status.set(media, { status: "online", file: new File([], `${name}.wav`) });
  }
  const clips = [
    [VOICE, files.voice, 0, 10],
    [MUSIC, files.music, 0, 20],
    [OTHER, files.other, 30, 5],
  ] as const;
  clips.forEach(([clip, media, start, duration], i) => {
    const track = id(`t${i}`);
    for (const command of [
      { type: "track.add", payload: { sequence, id: track, kind: "audio" } },
      {
        type: "clip.add",
        payload: {
          track,
          clips: [{ id: clip, media, start: start * SEC, duration: duration * SEC }],
        },
      },
    ]) {
      const result = store.dispatch(command);
      if (!result.ok) throw new Error(result.error.message);
    }
  });
  view.set({ sequence, selection: [MUSIC] });
});

describe("ducking in the editor", () => {
  it("looks only at sounds playing with the music, once per file, and ducks in one step", async () => {
    const ducking = make();
    const steps = store.undoLabels.length;
    expect(await ducking.run()).toEqual({ ok: true, message: "1 clip ducked." });
    expect(looked).toEqual(["voice.wav"]);
    expect(store.undoLabels.length).toBe(steps + 1);
    const { amount, fadeDown, fadeUp } = DUCK_DEFAULTS;
    expect(gain(MUSIC)).toEqual([
      [4 - fadeDown / SEC, 0],
      [4, -amount],
      [6, -amount],
      [6 + fadeUp / SEC, 0],
    ]);
    ducking.setShape({ amount: 20 });
    await ducking.run();
    expect(looked).toHaveLength(1);
    expect(gain(MUSIC)?.[1]).toEqual([4, -20]);
    expect(ducking.busy).toBe(false);
  });

  it("uses the clips as they are when the search ends", async () => {
    const ducking = make();
    const before = answer;
    answer = async (file) => {
      store.dispatch({ type: "clip.move", payload: { moves: [{ clip: VOICE, start: SEC }] } });
      return before(file);
    };
    await ducking.run();
    const voice = store.project.sequences[0]?.tracks[0]?.clips[0];
    expect(gain(MUSIC)?.[1]?.[0]).toBe(4 + (voice?.start ?? 0) / SEC);
  });

  it("says plainly why nothing was ducked", async () => {
    const ducking = make();
    const run = async () => (await ducking.run()).message;
    view.set({ selection: [] });
    expect(await run()).toBe("Select a clip with sound to duck.");
    view.set({ selection: [OTHER] });
    expect(await run()).toBe("Nothing of the chosen voice sounds while the selected clips play.");
    view.set({ selection: [VOICE] });
    expect(await run()).toBe("No speech was found in the voice.");
    kept.clear();
    answer = async () => ({ ok: false, reason: "cancelled" });
    expect(await run()).toBe("");
    answer = async () => ({ ok: false, reason: "failed", message: "broken" });
    expect(await run()).toBe("The speech could not be found: broken");
    expect(store.undoLabels.filter((l) => l.startsWith("Duck"))).toEqual([]);
  });

  it("falls back to every other track when the chosen voice is gone", () => {
    const ducking = make();
    view.set({ selection: [VOICE] });
    expect(ducking.voiceFromSelection()).toBe(true);
    expect(ducking.currentVoice()).toEqual({ clips: [VOICE] });
    store.dispatch({ type: "clip.delete", payload: { clips: [VOICE] } });
    expect(ducking.currentVoice()).toEqual({ others: true });
    ducking.setVoice({ track: id("gone") });
    expect(ducking.currentVoice()).toEqual({ others: true });
  });

  it("keeps its settings in this browser, and takes the defaults for nonsense", () => {
    const stored = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => stored.get(k) ?? null,
      setItem: (k: string, v: string) => stored.set(k, v),
    });
    make().setShape({ amount: 9, hold: 2 * SEC });
    expect(readShape()).toEqual({ ...DUCK_DEFAULTS, amount: 9, hold: 2 * SEC });
    const key = [...stored.keys()][0] as string;
    stored.set(key, JSON.stringify({ version: 1, amount: 99, hold: "x", fadeUp: SEC }));
    expect(readShape()).toEqual({ ...DUCK_DEFAULTS, fadeUp: SEC });
    stored.set(key, "{");
    expect(readShape()).toEqual(DUCK_DEFAULTS);
    vi.unstubAllGlobals();
  });
});

describe("noise reduction in the editor", () => {
  const PROFILE = Array.from({ length: 77 }, () => -60);
  const service = (result: unknown) =>
    new NoiseReduction(store, {
      readable: () => true,
      measureNoise: () => ({ id: 1, done: Promise.resolve(result) }),
    } as unknown as Exports);
  const chain = (clip: string) =>
    (
      store.project.sequences[0]?.tracks.flatMap((x) => x.clips).find((c) => c.id === clip)
        ?.components as unknown as { type: string; id?: string; profile?: number[] }[]
    ).filter((c) => c.type.startsWith("audio"));

  it("adds it first on every clip it could learn from, in one undo step", async () => {
    const eq = { target: { clips: [VOICE] }, type: "audioEq", id: id("eq") };
    expect(store.dispatch({ type: "audioEffect.add", payload: eq }).ok).toBe(true);
    const steps = store.undoLabels.length;
    const noise = service({ ok: true, value: [PROFILE, null] });
    const outcome = await noise.add({ clips: [VOICE, MUSIC] });
    expect(outcome.ok).toBe(true);
    expect(outcome.message).toContain("1 clip had too little sound");
    expect(store.undoLabels.length).toBe(steps + 1);
    expect(chain(VOICE).map((c) => c.type)).toEqual(["audioNoise", "audioEq"]);
    expect(chain(VOICE)[0]?.profile).toEqual(PROFILE);
    expect(chain(MUSIC)).toEqual([]);
    const other = PROFILE.map(() => -50);
    const node = chain(VOICE)[0]?.id as string;
    await service({ ok: true, value: [other] }).relearn({ clips: [VOICE] }, node);
    expect(chain(VOICE)[0]?.profile).toEqual(other);
  });

  it("changes nothing when it learned nothing, failed or was cancelled", async () => {
    const { project } = store;
    for (const [result, message] of [
      [{ ok: true, value: [null] }, "too little sound"],
      [{ ok: false, reason: "failed", message: "broken" }, "broken"],
      [{ ok: false, reason: "cancelled" }, ""],
    ] as const) {
      const outcome = await service(result).add({ clips: [VOICE] });
      expect(outcome.ok).toBe(false);
      expect(outcome.message).toContain(message);
    }
    expect(store.project).toBe(project);
  });
});
