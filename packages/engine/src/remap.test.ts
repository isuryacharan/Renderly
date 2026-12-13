// Remapped clips in the engine (S9.6, decision 0056): each stretch is a run that reads its file one
// way, its source time core's own, inverted to place decoded frames.
import {
  CURRENT_VERSION,
  evaluateSequence,
  keyedTime,
  projectSchema,
  REVERSE_SLACK,
  type Key,
  type Project,
} from "@renderly/core";
import { REVERSE_MARGIN, reversedInterval } from "@renderly/media";
import { describe, expect, it } from "vitest";
import { cutsFromGraph } from "./project";
import { runAt, shownTime, sourceTime, timelineTime, toTimeline, type Run } from "./timeline";

const SEC = 705_600_000;
const F = SEC / 30;
const id = (prefix: string) => prefix.padEnd(16, "0");
const LENGTH = 20 * SEC;

const keys: Key[] = [
  { t: 0, v: 2 * SEC, ease: "auto" },
  { t: SEC, v: 5 * SEC, ease: "hold" },
  { t: 1.5 * SEC, v: 5 * SEC, ease: "bezier" },
  { t: 3 * SEC, v: SEC, ease: "linear" },
  { t: 4 * SEC, v: 9 * SEC, ease: "linear" },
];

function project(components: unknown[] = []): Project {
  return projectSchema().parse({
    format: "renderly",
    version: CURRENT_VERSION,
    id: id("pj"),
    name: "Remap",
    revision: 0,
    media: [
      {
        id: id("mav"),
        name: "av.mp4",
        link: "handle",
        path: "av.mp4",
        fingerprint: { size: 1, modified: 1, head: "x" },
        duration: LENGTH,
        video: { width: 1920, height: 1080, fps: [30, 1], codec: "avc" },
      },
    ],
    sequences: [
      {
        id: id("sq"),
        name: "Main",
        width: 1920,
        height: 1080,
        fps: [30, 1],
        tracks: [
          {
            id: id("tv"),
            kind: "video",
            clips: [
              {
                id: id("ca"),
                media: id("mav"),
                start: SEC,
                duration: 4 * SEC,
                in: 0,
                speed: 1,
                enabled: true,
                components: [{ type: "remap", time: 0, keys: { time: keys } }, ...components],
              },
            ],
          },
        ],
      },
    ],
  });
}

const runs = (p: Project) => toTimeline(cutsFromGraph(evaluateSequence(p, id("sq")), () => 0)).runs;

/**
 * The frame numbers a decoder hands a run, each with the timeline time it is shown from: the file
 * has a frame every 1/30 s, read backwards with the margin the decoder has.
 */
function decoded(run: Run): { frame: number; from: number }[] {
  const out: { frame: number; from: number }[] = [];
  for (let n = 0; n < LENGTH / F; n++) {
    const { time, duration } =
      run.reverse === undefined
        ? { time: n * F, duration: F }
        : reversedInterval(n * F, F, run.reverse);
    if (time + duration <= run.in || time >= run.out) continue;
    out.push({ frame: n, from: timelineTime(run, time) });
  }
  return out.sort(
    (a, b) => a.from - b.from || (run.reverse === undefined ? 1 : -1) * (a.frame - b.frame),
  );
}

describe("a remapped clip's runs", () => {
  it("agree with the decoder about the slack of reading backwards", () => {
    expect(REVERSE_SLACK).toBe(REVERSE_MARGIN);
  });

  it("are a run for every stretch, backwards ones in reversed time", () => {
    const list = runs(project());
    expect(list.map((r) => [r.freeze ?? false, r.reverse ?? null])).toEqual([
      [false, null],
      [true, null],
      [false, LENGTH],
      [false, null],
    ]);
    list.forEach((r, i) => expect(r.start).toBe(i === 0 ? SEC : list[i - 1]?.end));
  });

  it("show, from what the decoder hands them, the frame the keys say at every frame", () => {
    const list = runs(project());
    for (let n = 30; n < 150; n++) {
      const t = n * F;
      const run = list[runAt(list, t)] as Run;
      const want = Math.floor(keyedTime(keys, t - SEC, LENGTH - 1) / F);
      if (run.freeze) {
        expect(Math.floor(run.in / F)).toBe(want);
        continue;
      }
      const last = decoded(run)
        .filter((d) => d.from <= t)
        .pop();
      expect(last?.frame).toBe(want);
      // And back: the time a source time is shown from is never after it is shown.
      expect(timelineTime(run, sourceTime(run, t))).toBeLessThanOrEqual(t);
    }
  });

  it("count held frames (FPS lag) from the clip's start and stay inside the stretch", () => {
    const list = runs(
      project([
        {
          type: "effect",
          id: id("ef"),
          pack: "builtin.effects",
          item: "fps-lag",
          version: "1.0.0",
          enabled: true,
          params: { rate: 10 },
        },
      ]),
    );
    expect(list.filter((r) => r.hold).length).toBeGreaterThan(2);
    for (const run of list) {
      if (!run.hold || run.freeze) continue;
      for (let t = run.start; t < run.end; t += F)
        expect(shownTime(run, t)).toBeGreaterThanOrEqual(run.start);
    }
  });
});
