import { describe, expect, it } from "vitest";
import { ClockBuffer, PlaybackState } from "./clock";
import { LaneMix, planFromCuts } from "./lane-mix";
import { Mixer } from "./mix";
import { PlaybackCore, PREFILL_SECONDS, type MixCapture } from "./playback-core";
import { AudioRing } from "./ring";

const RATE = 48_000;
const QUANTUM = 128;

/** A full-scale 1 kHz sine on one lane: one voice at full volume, as long as the ring. */
function sineRing(seconds: number, complete = false): LaneMix {
  const frames = Math.round(seconds * RATE);
  const ring = AudioRing.create(2, frames + 1);
  const sine = Float32Array.from({ length: frames }, (_, i) =>
    Math.sin((2 * Math.PI * 1000 * i) / RATE),
  );
  ring.write([sine, sine], 0, frames);
  if (complete) ring.markComplete();
  const flicks = Math.round((frames * 705_600_000) / RATE);
  const plan = planFromCuts([{ source: 0, in: 0, out: flicks, start: 0 }], RATE);
  return new LaneMix([ring], plan, 0, QUANTUM);
}

function setup() {
  const clock = new ClockBuffer();
  const core = new PlaybackCore(clock, RATE);
  let frame = 0;
  const run = (quanta: number) => {
    const outputs: Float32Array[][] = [];
    for (let q = 0; q < quanta; q++) {
      const out = [new Float32Array(QUANTUM), new Float32Array(QUANTUM)];
      core.process(out, frame);
      frame += QUANTUM;
      outputs.push(out);
    }
    return outputs;
  };
  return { clock, core, run };
}

/** The largest change between consecutive samples a 1 kHz full-scale sine makes. */
const SINE_STEP = 2 * Math.PI * (1000 / RATE);

describe("PlaybackCore", () => {
  it("waits for the go flag before playing", () => {
    const { clock, core, run } = setup();
    core.start(1, sineRing(1));
    run(4);
    expect(clock.read()?.state).toBe(PlaybackState.Priming);
    expect(clock.read()?.consumed).toBe(0);

    clock.setGo(1);
    run(4);
    expect(clock.read()?.state).toBe(PlaybackState.Playing);
    expect(clock.read()?.consumed).toBe(4 * QUANTUM);
  });

  it("waits until the ring is prefilled", () => {
    const { clock, core, run } = setup();
    core.start(1, sineRing(PREFILL_SECONDS / 2));
    clock.setGo(1);
    run(2);
    expect(clock.read()?.state).toBe(PlaybackState.Priming);
  });

  it("starts and stops without a step larger than the signal's own", () => {
    const { clock, core, run } = setup();
    core.start(1, sineRing(1));
    clock.setGo(1);
    run(40);
    core.stop();
    run(10);
    const { maxStep, maxStepTransition } = clock.diagnostics();
    expect(maxStep).toBeLessThanOrEqual(SINE_STEP * 1.01);
    expect(maxStepTransition).toBeLessThanOrEqual(SINE_STEP * 1.01);
    expect(clock.read()?.state).toBe(PlaybackState.Idle);
  });

  it("fades the old session out before a new one starts", () => {
    const { clock, core, run } = setup();
    core.start(1, sineRing(1));
    clock.setGo(1);
    run(20);
    core.start(2, sineRing(1));
    clock.setGo(2);
    run(1);
    expect(clock.read()?.session).toBe(1); // still fading out
    run(10);
    expect(clock.read()?.session).toBe(2);
    expect(clock.diagnostics().maxStepTransition).toBeLessThanOrEqual(SINE_STEP * 1.01);
  });

  it("counts an underrun when the ring runs dry while playing", () => {
    const { clock, core, run } = setup();
    core.start(1, sineRing(PREFILL_SECONDS + 0.001));
    clock.setGo(1);
    run(60);
    expect(clock.diagnostics().underruns).toBeGreaterThan(0);
  });
});

describe("PlaybackCore at the end of the audio", () => {
  it("stops the published clock where the last sample ended, so the heard time can reach it", () => {
    const clock = new ClockBuffer();
    const core = new PlaybackCore(clock, RATE);
    core.start(1, sineRing(PREFILL_SECONDS + 0.01, true));
    clock.setGo(1);
    let frame = 0;
    const out = () => [new Float32Array(QUANTUM), new Float32Array(QUANTUM)];
    for (let q = 0; q < 60; q++) {
      core.process(out(), frame);
      frame += QUANTUM;
    }
    const reading = clock.read();
    const total = Math.round((PREFILL_SECONDS + 0.01) * RATE);
    expect(reading?.consumed).toBe(total);
    // The last consumed sample ended partway through an earlier quantum, not at the latest one.
    expect(reading?.quantumEndFrame).toBe(total);
    // A complete ring running dry is the end, not an underrun.
    expect(clock.diagnostics().underruns).toBe(0);
  });
});

describe("PlaybackCore levels and capture", () => {
  it("publishes peak levels for the meters and records the mix for tests", () => {
    const clock = new ClockBuffer();
    const meters = new Float32Array(4);
    const core = new PlaybackCore(clock, RATE, 2, meters);
    const capture: MixCapture = {
      header: new Int32Array(2),
      left: new Float32Array(1000),
      right: new Float32Array(1000),
    };
    core.captureNext(capture);
    core.start(1, sineRing(1));
    clock.setGo(1);
    for (let q = 0, frame = 0; q < 20; q++, frame += QUANTUM)
      core.process([new Float32Array(QUANTUM), new Float32Array(QUANTUM)], frame);
    expect(meters[0]).toBeGreaterThan(0.99);
    expect(meters[2]).toBeGreaterThan(0.99); // track 0
    expect([...capture.header]).toEqual([1000, 0]);
    // The capture is the mix itself, before the start ramp.
    expect(capture.left[1]).toBeCloseTo(Math.sin((2 * Math.PI * 1000) / RATE), 6);
  });

  it("takes new levels while playing", () => {
    const mix = sineRing(1);
    const quiet = planFromCuts([{ source: 0, in: 0, out: 705_600_000, start: 0 }], RATE);
    quiet.voices[0]![0]!.gain = -60;
    const mixer = mix.mixer;
    expect(mixer).toBeInstanceOf(Mixer);
    const clock = new ClockBuffer();
    const core = new PlaybackCore(clock, RATE);
    core.start(1, mix);
    core.update(1, quiet);
    clock.setGo(1);
    const out = [new Float32Array(QUANTUM), new Float32Array(QUANTUM)];
    for (let q = 0, frame = 0; q < 10; q++, frame += QUANTUM) core.process(out, frame);
    expect(Math.max(...out[0]!.map(Math.abs))).toBe(0);
  });
});

describe("LaneMix", () => {
  it("never waits on a lane whose decoding has finished", () => {
    const plan = planFromCuts(
      [
        { source: 0, in: 0, out: 705_600_000, start: 0 },
        { source: 0, in: 0, out: 14_700 * 300, start: 0 },
      ],
      RATE,
    );
    const long = AudioRing.create(2, 2000);
    const short = AudioRing.create(2, 2000);
    const ones = new Float32Array(1000).fill(1);
    long.write([ones, ones], 0, 1000);
    short.write([ones, ones], 0, 300);
    short.markComplete();
    const mix = new LaneMix([long, short], plan, 0, 1024);
    expect(mix.available()).toBe(1000);
    const out = [new Float32Array(1024), new Float32Array(1024)];
    expect(mix.mix(out, 1024)).toBe(1000);
    expect([out[0]![0], out[0]![299], out[0]![300]]).toEqual([2, 2, 1]);
    long.markComplete();
    expect(mix.done).toBe(true);
  });
});
