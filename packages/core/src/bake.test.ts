// Audio to keyframes (S8.5, decision 0054): the numbers a sound gives on every frame, and the
// command that writes them as keys.

import fc from "fast-check";
import { describe, expect, it } from "vitest";
import "./bake-command";
import "./basic-commands";
import "./editing-commands";
import "./keyframe-commands";
import "./link-commands";
import "./remap-command";
import "./reverse-command";
import { MAX_BAKED_KEYS } from "./bake-command";
import { undrivenAt, valueAt, type Key } from "./keyframes";
import { serialiseProject } from "./migrate";
import { reversedFrom } from "./reverse";
import { CURRENT_VERSION, projectSchema, type Clip, type Project } from "./schema";
import {
  fullRange,
  levelOnFrames,
  ontoRange,
  pulsesOnFrames,
  smoothFrames,
  type FrameValues,
} from "./sound-frames";
import { ProjectStore } from "./store";
import { clipEnd, clipTiming } from "./timeline";
import { clipOffset, presetCurve } from "./timemap";

const id = (prefix: string) => prefix.padEnd(16, "0");
const SEC = 705_600_000;
const F = SEC / 30;
const RATE = 200;
const EACH = SEC / RATE;
const LENGTH = 60 * SEC + 12_345; // no whole number of frames, as real files have
const SONG = id("csng");
const PIC = id("cpc");

/** Peaks that differ everywhere, so reading a wrong one shows. */
const PEAKS = Uint8Array.from({ length: Math.ceil(LENGTH / EACH) }, (_, i) => {
  const h = Math.imul(i ^ 0x9e3779b9, 0x85ebca6b) >>> 0;
  return i % 400 < 40 ? 0 : h % 256;
});

const track = (name: string, kind: string, clips: unknown[], more = {}) => ({
  id: id(name),
  kind,
  name: "",
  locked: false,
  hidden: false,
  muted: false,
  magnetic: false,
  clips,
  ...more,
});

const clip = (cid: string, start: number, duration: number, components: unknown[] = []) => ({
  id: cid,
  media: id("mav"),
  start: start * F,
  duration: duration * F,
  in: 0,
  speed: 1,
  enabled: true,
  components,
});

function project(picture: Record<string, unknown>[] = [], fps = [30, 1]): Project {
  return projectSchema().parse({
    format: "renderly",
    version: CURRENT_VERSION,
    id: id("pr"),
    name: "Bake",
    revision: 0,
    packs: [],
    luts: [],
    fonts: [],
    media: [
      {
        id: id("mav"),
        name: "song.mp4",
        link: "handle",
        path: "song.mp4",
        fingerprint: { size: 1, modified: 0, head: "0".repeat(64) },
        duration: LENGTH,
        video: { width: 1920, height: 1080, fps: [30, 1], codec: "avc", rotation: 0 },
        audio: { channels: 2, sampleRate: 48_000, codec: "aac", streams: 1 },
      },
    ],
    sequences: [
      {
        id: id("sq"),
        name: "Main",
        width: 1920,
        height: 1080,
        fps,
        markers: [],
        tracks: [
          track("v1", "video", [clip(PIC, 0, 300, picture)]),
          track("a1", "audio", [clip(SONG, 30, 600)]),
        ],
      },
    ],
  });
}

const clipOf = (store: ProjectStore, cid: string): Clip =>
  store.project.sequences
    .flatMap((s) => s.tracks.flatMap((t) => t.clips))
    .find((c) => c.id === cid) as Clip;

const run = (store: ProjectStore, type: string, payload: Record<string, unknown>) => {
  const result = store.dispatch({ type, payload });
  if (!result.ok) throw new Error(`${type}: ${result.error.message}`);
};

const keysOf = (c: Clip, field: string, type = "transform") =>
  (c.components as { type: string; keys?: Record<string, Key[]> }[]).find((x) => x.type === type)
    ?.keys?.[field] as Key[];

const bake = (store: ProjectStore, values: FrameValues, more: Record<string, unknown> = {}) =>
  store.dispatch({
    type: "keyframe.bake",
    payload: { clips: [PIC], component: "transform", paths: ["opacity"], ...values, ...more },
  });

/**
 * The level worked out the other way round: every peak is placed on the timeline and raises the
 * frames it sounds in. Peaks within a flick of a frame's edge may count on either side.
 */
function levelByPeak(c: Clip, reversed: number | undefined, slack: number): number[] {
  const timing = clipTiming(c);
  const frames = new Array<number>(Math.round(c.duration / F)).fill(0);
  for (let i = 0; i < PEAKS.length; i++) {
    const ends = [i * EACH, (i + 1) * EACH].map(
      (t) => (reversed === undefined ? t : reversed - t) - c.in,
    );
    const a = Math.max(0, Math.min(...ends)) + slack;
    const b = Math.min(timing.span, Math.max(...ends)) - slack;
    if (a >= b) continue;
    const from = Math.floor(clipOffset(timing, a) / F);
    const to = Math.min(frames.length - 1, Math.ceil(clipOffset(timing, b) / F) - 1);
    for (let n = from; n <= to; n++)
      frames[n] = Math.max(frames[n] as number, (PEAKS[i] as number) / 255);
  }
  return frames;
}

/** Ways the sound can be laid on the timeline: trims, speeds, a curve, backwards. */
const CASES: [string, (store: ProjectStore) => void][] = [
  ["as it is", () => undefined],
  [
    "trimmed at both ends",
    (s) => {
      run(s, "clip.trim", { clips: [SONG], edge: "start", delta: 47 * F });
      run(s, "clip.trim", { clips: [SONG], edge: "end", delta: -31 * F });
    },
  ],
  ["twice as fast", (s) => run(s, "clip.speed", { clips: [SONG], speed: 2 })],
  ["at 0.37×", (s) => run(s, "clip.speed", { clips: [SONG], speed: 0.37 })],
  [
    "along a speed curve, trimmed",
    (s) => {
      run(s, "clip.speed", { clips: [SONG], curve: presetCurve("hero") });
      run(s, "clip.trim", { clips: [SONG], edge: "start", delta: 20 * F });
    },
  ],
  ["backwards", (s) => run(s, "clip.reverse", { clips: [SONG], reversed: true })],
  [
    "backwards at 1.5×, trimmed",
    (s) => {
      run(s, "clip.reverse", { clips: [SONG], reversed: true });
      run(s, "clip.speed", { clips: [SONG], speed: 1.5 });
      run(s, "clip.trim", { clips: [SONG], edge: "start", delta: 33 * F });
    },
  ],
];

describe("a sound on the sequence's frames", () => {
  it.each(CASES)("its level is the loudest peak each frame plays: %s", (_, change) => {
    const store = new ProjectStore(project());
    change(store);
    const song = clipOf(store, SONG);
    const reversed = reversedFrom(store.project, song);
    const { start, values } = levelOnFrames(song, PEAKS, RATE, F, reversed);
    expect(start).toBe(song.start);
    expect(values).toHaveLength(Math.round(song.duration / F));
    const least = levelByPeak(song, reversed, 2);
    const most = levelByPeak(song, reversed, -2);
    values.forEach((v, n) => {
      expect(v).toBeGreaterThanOrEqual(least[n] as number);
      expect(v).toBeLessThanOrEqual(most[n] as number);
    });
    // The two bounds are the same number nearly everywhere, so the check above is an equality.
    expect(values.filter((_, n) => least[n] !== most[n]).length).toBeLessThan(values.length * 0.2);
  });

  it.each(CASES)("its baked keys equal it at every frame: %s", (_, change) => {
    const store = new ProjectStore(project());
    change(store);
    const song = clipOf(store, SONG);
    const level = levelOnFrames(song, PEAKS, RATE, F, reversedFrom(store.project, song));
    const values = fullRange(smoothFrames(level.values, F, 0.1 * SEC)).map((s) =>
      ontoRange(s, 0.2, 0.9),
    );
    const before = serialiseProject(store.project);
    const steps = store.undoLabels.length;
    expect(bake(store, { start: level.start, values })).toMatchObject({ ok: true });
    expect(store.undoLabels.length).toBe(steps + 1);
    const picture = clipOf(store, PIC);
    const keys = keysOf(picture, "opacity");
    let compared = 0;
    for (let t = picture.start; t < clipEnd(picture); t += F) {
      const n = (t - level.start) / F;
      const wanted = n >= 0 && n < values.length ? (values[n] as number) : 1;
      expect(Math.abs((valueAt(keys, t - picture.start) as number) - wanted)).toBeLessThan(1e-11);
      if (n >= 0 && n < values.length) compared++;
    }
    expect(compared).toBeGreaterThan(100);
    store.undo();
    const revision = (text: string) => text.replace(/"revision": ?\d+/, "");
    expect(revision(serialiseProject(store.project))).toBe(revision(before));
  });

  it.each(CASES)("a beat's pulse is on the frame nearest to where it plays: %s", (_, change) => {
    const store = new ProjectStore(project());
    change(store);
    const song = clipOf(store, SONG);
    const reversed = reversedFrom(store.project, song);
    const timing = clipTiming(song);
    const beats = Array.from({ length: 120 }, (_, i) => Math.round((0.21 + i * 0.5) * SEC));
    const { start, values } = pulsesOnFrames(song, beats, F, { attack: 0, decay: F }, reversed);
    const wanted = new Set<number>();
    for (const beat of beats) {
      const s = (reversed === undefined ? beat : reversed - beat) - song.in;
      if (s >= 0 && s < timing.span)
        wanted.add(Math.min(values.length - 1, Math.round(clipOffset(timing, s) / F)));
    }
    expect(start).toBe(song.start);
    expect(wanted.size).toBeGreaterThan(8);
    expect(values.flatMap((v, n) => (v === 1 ? [n] : []))).toEqual(
      [...wanted].sort((a, b) => a - b),
    );
    expect(values.every((v) => v === 0 || v === 1)).toBe(true);
  });

  it("shapes a pulse by its attack and decay and keeps the higher of two that meet", () => {
    const c = { start: 0, duration: 20 * F, in: 0, speed: 1, components: [] };
    const { values } = pulsesOnFrames(c, [5 * F, 8 * F], F, { attack: 2 * F, decay: 4 * F });
    expect(values.slice(3, 13)).toEqual([0, 0.5, 1, 0.75, 0.5, 1, 0.75, 0.5, 0.25, 0]);
  });

  it("smooths without moving a peak, and stretches to the full range", () => {
    const one = [0, 0, 0, 0, 1, 0, 0, 0, 0];
    const smooth = smoothFrames(one, F, 2 * F);
    expect(smooth.indexOf(Math.max(...smooth))).toBe(4);
    expect(smooth[2]).toBeCloseTo(smooth[6] as number, 12);
    expect(smoothFrames(one, F, 0)).toEqual(one);
    expect(fullRange([0.2, 0.4, 0.3])).toEqual([0, 1, expect.closeTo(0.5, 12)]);
    expect(fullRange([0, 0])).toEqual([0, 0]);
    expect(fullRange([0.4, 0.4])).toEqual([1, 1]);
  });

  it("follows a remapped sound that turns round: its level, and a beat both times it is passed", () => {
    // Source 0 to 1 s forwards, then back to 0.
    const keys = { time: [0, SEC, 0].map((v, i) => ({ t: i * SEC, v, ease: "linear" })) };
    const c = clip(SONG, 0, 60, [{ type: "remap", time: 0, keys }]) as unknown as Clip;
    // Loud only from 0.5 to 0.6 s of the file.
    const peaks = Uint8Array.from({ length: RATE }, (_, i) => (i >= 100 && i < 120 ? 255 : 0));
    const level = levelOnFrames(c, peaks, RATE, F).values;
    expect(level.flatMap((v, n) => (v === 1 ? [n] : []))).toEqual([15, 16, 17, 42, 43, 44]);
    const beats = pulsesOnFrames(c, [0.51 * SEC], F, { attack: 0, decay: F }).values;
    expect(beats.flatMap((v, n) => (v === 1 ? [n] : []))).toEqual([15, 44]);
  });
});

describe("keyframe.bake", () => {
  /** A list of keys of every easing, some off the frame grid, perhaps repeating outside them. */
  const list = (pair: boolean) =>
    fc
      .record({
        keys: fc.uniqueArray(
          fc.record({
            t: fc.oneof(
              fc.integer({ min: 0, max: 320 }).map((n) => n * F),
              fc.integer({ min: 0, max: 320 * F }),
            ),
            v: pair
              ? fc.tuple(
                  fc.double({ min: 0.1, max: 3, noNaN: true }),
                  fc.double({ min: 0.1, max: 3, noNaN: true }),
                )
              : fc.double({ min: -90, max: 90, noNaN: true }),
            ease: fc.constantFrom("linear", "auto", "bezier", "hold"),
          }),
          { selector: (k) => k.t, minLength: 1, maxLength: 6 },
        ),
        after: fc.constantFrom(undefined, undefined, "loop", "pingPong", "continue"),
      })
      .map(({ keys, after }) => {
        const sorted = [...keys].sort((a, b) => a.t - b.t) as unknown as Key[];
        if (after) (sorted.at(-1) as Key).after = after as "loop";
        return sorted;
      });

  it("replaces the frames it covers and leaves every other frame's value as it was", () => {
    fc.assert(
      fc.property(
        list(false),
        fc.integer({ min: 0, max: 290 }),
        fc.array(fc.double({ min: -90, max: 90, noNaN: true }), { minLength: 1, maxLength: 120 }),
        (keys, from, values) => {
          const store = new ProjectStore(
            project([{ type: "transform", rotation: 5, keys: { rotation: keys } }]),
          );
          expect(bake(store, { start: from * F, values }, { paths: ["rotation"] }).ok).toBe(true);
          const baked = keysOf(clipOf(store, PIC), "rotation");
          for (let n = 0; n < 300; n++) {
            const inside = n >= from && n < from + values.length;
            const wanted = inside
              ? (values[n - from] as number)
              : (undrivenAt(keys, n * F) as number);
            const size = Math.max(1, Math.abs(wanted));
            expect(Math.abs((valueAt(baked, n * F) as number) - wanted)).toBeLessThan(1e-5 * size);
          }
        },
      ),
      { numRuns: 300 },
    );
  });

  it("keys one axis of a pair and leaves the other's motion", () => {
    fc.assert(
      fc.property(list(true), (keys) => {
        const store = new ProjectStore(project([{ type: "transform", keys: { scale: keys } }]));
        const values = Array.from({ length: 100 }, (_, i) => 1 + (i % 7) / 10);
        expect(bake(store, { start: 50 * F, values }, { paths: ["scale.x"] }).ok).toBe(true);
        const baked = keysOf(clipOf(store, PIC), "scale");
        for (let n = 0; n < 300; n++) {
          const [x, y] = valueAt(baked, n * F) as [number, number];
          const was = undrivenAt(keys, n * F) as [number, number];
          expect(y).toBeCloseTo(was[1], 4);
          expect(x).toBeCloseTo(n >= 50 && n < 150 ? (values[n - 50] as number) : was[0], 4);
        }
      }),
      { numRuns: 100 },
    );
  });

  it("keys both axes together, separated pairs, effects' parameters and audio volume", () => {
    const values = [1, 2, 1, 3];
    const store = new ProjectStore(
      project([
        { type: "transform", separated: ["position"] },
        {
          type: "effect",
          id: id("fx"),
          pack: "builtin.effects",
          item: "vignette",
          version: "1.0.0",
          enabled: true,
          params: { amount: 0.5 },
        },
      ]),
    );
    const start = 0;
    expect(bake(store, { start, values }, { paths: ["scale.x", "scale.y"] }).ok).toBe(true);
    expect(valueAt(keysOf(clipOf(store, PIC), "scale"), F)).toEqual([2, 2]);
    expect(bake(store, { start, values }, { paths: ["position.x"] }).ok).toBe(true);
    expect(valueAt(keysOf(clipOf(store, PIC), "position.x"), 3 * F)).toBe(3);
    const effect = { component: "effect", effect: id("fx"), paths: ["params.amount"] };
    expect(bake(store, { start, values }, effect).ok).toBe(true);
    expect(valueAt(keysOf(clipOf(store, PIC), "amount", "effect"), F)).toBe(2);
    expect(bake(store, { start, values }, { component: "audio", paths: ["gain"] }).ok).toBe(true);
    expect(valueAt(keysOf(clipOf(store, PIC), "gain", "audio"), F)).toBe(2);
  });

  it("keeps only the keys a straight line does not give", () => {
    const store = new ProjectStore(project());
    const silent = new Array<number>(100).fill(0.25);
    const pulse = [1, 0.8, 0.6, 0.4, 0.2, 0];
    expect(bake(store, { start: 0, values: [...silent, ...pulse, ...silent] }).ok).toBe(true);
    // Both ends of each held stretch, the pulse's two ends and the first frame after the sound.
    expect(keysOf(clipOf(store, PIC), "opacity").map((k) => k.t / F)).toEqual([
      0, 99, 100, 105, 106, 205, 206,
    ]);
  });

  it("refuses with a reason, changing nothing", () => {
    const refused = (
      picture: Record<string, unknown>[],
      more: Record<string, unknown>,
      values: number[] = [0.5],
    ) => {
      const store = new ProjectStore(project(picture));
      const before = serialiseProject(store.project);
      const result = bake(store, { start: 0, values }, more);
      expect(serialiseProject(store.project)).toBe(before);
      return result.ok ? "" : result.error.message;
    };
    const driven = { type: "transform", exprs: { opacity: { source: "0.5", links: {} } } };
    expect(refused([driven], {})).toMatch(/follows an expression/);
    expect(refused([], {}, [1.5])).toMatch(/cannot be 1.5/);
    expect(refused([], { paths: ["flipX"] })).toMatch(/not a number that can be keyed/);
    expect(refused([], { start: 400 * F })).toMatch(/does not play while/);
    const store = new ProjectStore(project());
    run(store, "track.set", { tracks: [id("v1")], locked: true });
    expect(bake(store, { start: 0, values: [1] })).toMatchObject({ ok: false });
  });

  it("refuses more keys than a property may get, whatever the clip's length", () => {
    const long = project();
    const picture = (long.sequences[0]?.tracks[0]?.clips ?? [])[0] as Clip;
    picture.components = [];
    delete (picture as { media?: string }).media;
    picture.duration = 30_000 * F;
    (picture.components as unknown[]).push({ type: "null" });
    (long.sequences[0] as { tracks: { kind: string }[] }).tracks[0]!.kind = "effect";
    const store = new ProjectStore(long);
    const values = Array.from({ length: 30_000 }, (_, i) => (i % 2 ? 0.9 : 0.1));
    const result = bake(store, { start: 0, values });
    expect(result.ok ? "" : result.error.message).toMatch(`at most ${MAX_BAKED_KEYS}`);
    // The same length held still is two keys.
    expect(bake(store, { start: 0, values: values.map(() => 0.5) }).ok).toBe(true);
    expect(keysOf(clipOf(store, PIC), "opacity")).toHaveLength(2);
    const began = performance.now();
    expect(bake(store, { start: 0, values: values.slice(0, MAX_BAKED_KEYS - 10) }).ok).toBe(true);
    expect(performance.now() - began).toBeLessThan(5000);
  });
});
