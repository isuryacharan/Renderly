import { describe, expect, it } from "vitest";
import { TimeStretch, Varispeed, type SampleSource } from "./stretch";

const RATE = 48_000;

/** A stereo tone at `hz` (the right side at half level), `seconds` long, from sample 0. */
function tone(hz: number, seconds: number): SampleSource & { length: number } {
  const length = seconds * RATE;
  return {
    length,
    read(start, out, n) {
      for (let i = 0; i < n; i++) {
        const s = start + i;
        const v = s >= 0 && s < length ? 0.5 * Math.sin((2 * Math.PI * hz * s) / RATE) : 0;
        (out[0] as Float32Array)[i] = v;
        (out[1] as Float32Array)[i] = v / 2;
      }
    },
  };
}

/** Frequency by zero crossings and RMS of a plane. */
function measure(x: Float32Array) {
  let up = 0;
  let energy = 0;
  for (let i = 1; i < x.length; i++) {
    if ((x[i - 1] as number) < 0 && (x[i] as number) >= 0) up++;
    energy += (x[i] as number) ** 2;
  }
  return { hz: (up * RATE) / x.length, rms: Math.sqrt(energy / x.length) };
}

/** Renders `n` samples from `k` in chunks of `chunk`. */
function render(
  r: { render: (s: SampleSource, k: number, n: number, out: Float32Array[]) => void },
  source: SampleSource,
  k: number,
  n: number,
  chunk: number,
) {
  const out = [new Float32Array(n), new Float32Array(n)];
  const part = [new Float32Array(chunk), new Float32Array(chunk)];
  for (let done = 0; done < n; done += chunk) {
    const take = Math.min(chunk, n - done);
    r.render(source, k + done, take, part);
    out[0]?.set((part[0] as Float32Array).subarray(0, take), done);
    out[1]?.set((part[1] as Float32Array).subarray(0, take), done);
  }
  return out;
}

const RMS = 0.5 / Math.SQRT2;

describe("keeping the pitch", () => {
  it.each([0.25, 0.5, 2, 4])("at %s× a 440 Hz tone stays at 440 Hz and its level", (speed) => {
    const source = tone(440, 8);
    const stretch = new TimeStretch((k) => k * speed, 2, 0);
    const [left, right] = render(stretch, source, 0, RATE * 1.5, 128);
    const steady = (left as Float32Array).subarray(RATE * 0.25, RATE * 1.25);
    const { hz, rms } = measure(steady);
    expect(Math.abs(hz - 440)).toBeLessThan(3);
    expect(Math.abs(rms - RMS) / RMS).toBeLessThan(0.08);
    // The stereo image holds: the right side stays at half the left.
    const r = measure((right as Float32Array).subarray(RATE * 0.25, RATE * 1.25)).rms;
    expect(r / rms).toBeCloseTo(0.5, 2);
  });

  it("follows a changing speed", () => {
    const source = tone(1000, 10);
    // From 0.5× to 3× over two seconds: the source position is the integral.
    const speed = (k: number) => 0.5 + (2.5 * k) / (2 * RATE);
    const position = (k: number) => 0.5 * k + (2.5 * k * k) / (4 * RATE);
    const stretch = new TimeStretch(position, 2, 0);
    const [left] = render(stretch, source, 0, 2 * RATE, 256);
    for (const at of [0.3, 1, 1.7]) {
      const part = (left as Float32Array).subarray(at * RATE, at * RATE + RATE / 8);
      expect(Math.abs(measure(part).hz - 1000)).toBeLessThan(20);
      expect(speed(at * RATE)).toBeGreaterThan(0);
    }
  });

  it("gives the same samples in any chunks, and a restart warms up", () => {
    const source = tone(440, 6);
    const a = render(new TimeStretch((k) => k * 0.7, 2, 0), source, 0, RATE, 128);
    const b = render(new TimeStretch((k) => k * 0.7, 2, 0), source, 0, RATE, 1024);
    expect(b[0]).toEqual(a[0]);
    // Starting half way through renders the same tone from there, without a click.
    const late = render(new TimeStretch((k) => k * 0.7, 2, 0), source, RATE / 2, RATE / 4, 128);
    const { hz } = measure(late[0] as Float32Array);
    expect(Math.abs(hz - 440)).toBeLessThan(5);
    expect(Math.abs((late[0] as Float32Array)[0] as number)).toBeLessThan(0.6);
  });
});

describe("varispeed", () => {
  it("plays like a tape: twice as fast is an octave up, and it does not depend on the start", () => {
    const source = tone(440, 6);
    const fast = new Varispeed((k) => k * 2, 2);
    const [left] = render(fast, source, 0, RATE, 128);
    expect(Math.abs(measure(left as Float32Array).hz - 880)).toBeLessThan(2);
    const slow = render(new Varispeed((k) => k * 0.5, 2), source, 0, RATE, 128)[0] as Float32Array;
    expect(Math.abs(measure(slow).hz - 220)).toBeLessThan(2);
    const late = render(new Varispeed((k) => k * 0.5, 2), source, 1000, 2000, 333)[0];
    expect(late).toEqual(slow.subarray(1000, 3000));
  });
});
