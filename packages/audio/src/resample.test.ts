import { describe, expect, it } from "vitest";
import { Resampler, ResampledSource, STOPBAND_DB } from "./resample";
import { TimeStretch, Varispeed, type SampleSource } from "./stretch";

const OUT = 48_000;

/** A stereo tone at `hz` sampled at `rate` (the right side at half level), from sample 0. */
function tone(hz: number, rate: number, seconds: number, level = 0.5): SampleSource {
  const length = Math.round(seconds * rate);
  return {
    read(start, out, n) {
      for (let i = 0; i < n; i++) {
        const s = start + i;
        const v = s >= 0 && s < length ? level * Math.sin((2 * Math.PI * hz * s) / rate) : 0;
        (out[0] as Float32Array)[i] = v;
        (out[1] as Float32Array)[i] = v / 2;
      }
    },
  };
}

function renderChunks(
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
  return out as [Float32Array, Float32Array];
}

/** Frequency from the first and last upward zero crossing (interpolated), and RMS. */
function measure(x: Float32Array) {
  let first = -1;
  let last = -1;
  let count = 0;
  let energy = 0;
  for (let i = 1; i < x.length; i++) {
    const a = x[i - 1] as number;
    const b = x[i] as number;
    energy += b * b;
    if (a < 0 && b >= 0) {
      const at = i - 1 + a / (a - b);
      if (first < 0) first = at;
      last = at;
      count++;
    }
  }
  return { hz: ((count - 1) * OUT) / (last - first), rms: Math.sqrt(energy / (x.length - 1)) };
}

/** Level in dB (against the tone) of what is not the ideal tone at 48 kHz: images, aliases, ripple. */
function spurious(x: Float32Array, hz: number, level: number, from: number) {
  let error = 0;
  for (let i = 0; i < x.length; i++) {
    const ideal = level * Math.sin((2 * Math.PI * hz * (from + i)) / OUT);
    error += ((x[i] as number) - ideal) ** 2;
  }
  return 20 * Math.log10(Math.sqrt(error / x.length) / (level / Math.SQRT2));
}

describe("resampling to 48 kHz", () => {
  it.each([8_000, 22_050, 32_000, 44_100, 44_056, 88_200, 96_000, 192_000])(
    "a 1 kHz tone at %s Hz keeps its frequency, level and phase",
    (rate) => {
      const r = new Resampler(rate, OUT, 2);
      const [left, right] = renderChunks(r, tone(1000, rate, 3), OUT / 2, OUT * 2, 1024);
      const { hz, rms } = measure(left);
      expect(Math.abs(hz - 1000)).toBeLessThan(0.01);
      expect(Math.abs(rms / (0.5 / Math.SQRT2) - 1)).toBeLessThan(1e-3);
      expect(measure(right).rms / rms).toBeCloseTo(0.5, 4);
      // Anything else than the tone itself, at the right time, is far down.
      const db = spurious(left, 1000, 0.5, OUT / 2);
      expect(db).toBeLessThan(-110);
    },
  );

  it.each([
    [44_100, 15_000],
    [44_100, 19_000],
    [22_050, 9_000],
    [32_000, 12_000],
    [96_000, 18_000],
  ])("at %s Hz a %s Hz tone has no images or aliases above -100 dB", (rate, hz) => {
    const r = new Resampler(rate, OUT, 2);
    const [left] = renderChunks(r, tone(hz, rate, 2), OUT / 2, OUT, 1000);
    const db = spurious(left, hz, 0.5, OUT / 2);
    expect(db).toBeLessThan(-100);
    expect(Math.abs(measure(left).hz - hz)).toBeLessThan(1);
  });

  it.each([
    [96_000, 30_000],
    [96_000, 40_000],
    [192_000, 60_000],
    [88_200, 26_000],
  ])("from %s Hz, a %s Hz tone (above 24 kHz) is removed, not folded down", (rate, hz) => {
    const r = new Resampler(rate, OUT, 2);
    const [left] = renderChunks(r, tone(hz, rate, 2), OUT / 2, OUT, 1024);
    const { rms } = measure(left);
    const db = 20 * Math.log10(rms / (0.5 / Math.SQRT2));
    expect(db).toBeLessThan(-STOPBAND_DB + 5);
  });

  it("gives the same samples bit for bit in any chunking and from any start", () => {
    for (const rate of [44_100, 44_056, 96_000, 22_050]) {
      const source = tone(1234, rate, 3);
      const r = () => new Resampler(rate, OUT, 2);
      const whole = renderChunks(r(), source, 1000, 40_000, 40_000);
      for (const chunk of [1, 127, 128, 1024, 4801]) {
        const parts = renderChunks(r(), source, 1000, 40_000, chunk);
        expect(parts[0]).toEqual(whole[0]);
        expect(parts[1]).toEqual(whole[1]);
      }
      // From a later start (playback started mid-clip): the overlap is identical.
      const later = renderChunks(r(), source, 13_337, 20_000, 1024);
      expect(later[0]).toEqual(whole[0].subarray(12_337, 32_337));
    }
  });

  it("puts each source sample at its time: an impulse lands within a sample of it", () => {
    for (const rate of [44_100, 32_000, 22_050, 96_000]) {
      const at = Math.round(0.5 * rate) + 7;
      const impulse: SampleSource = {
        read(start, out, n) {
          for (const plane of out) plane.fill(0, 0, n);
          if (at >= start && at < start + n) for (const plane of out) plane[at - start] = 1;
        },
      };
      const [left] = renderChunks(new Resampler(rate, OUT, 2), impulse, 0, OUT, 1024);
      let peak = 0;
      for (let i = 1; i < left.length; i++)
        if ((left[i] as number) > (left[peak] as number)) peak = i;
      // The energy centre is where the impulse is, to a small fraction of a sample.
      let energy = 0;
      let moment = 0;
      for (let i = peak - 200; i < peak + 200; i++) {
        energy += (left[i] as number) ** 2;
        moment += (left[i] as number) ** 2 * i;
      }
      const expected = (at * OUT) / rate;
      expect(Math.abs(peak - expected)).toBeLessThanOrEqual(0.5);
      expect(Math.abs(moment / energy - expected)).toBeLessThan(0.01);
    }
  });

  it("a clip's span starts and ends on the output sample grid", () => {
    const r = new Resampler(44_100, OUT, 2);
    const src = new ResampledSource(tone(1000, 44_100, 3), r, 24_000, 72_000);
    const out = [new Float32Array(1000), new Float32Array(1000)];
    src.read(23_500, out, 1000);
    expect(out[0]?.subarray(0, 500).every((v) => v === 0)).toBe(true);
    expect(out[0]?.subarray(500).some((v) => v !== 0)).toBe(true);
    src.read(71_500, out, 1000);
    expect(out[0]?.subarray(500).every((v) => v === 0)).toBe(true);
    expect(out[0]?.[499]).not.toBe(0);
    // Inside the span it equals the resampler's own output.
    const direct = renderChunks(r, tone(1000, 44_100, 3), 30_000, 1000, 1000);
    src.read(30_000, out, 1000);
    expect(out[0]).toEqual(direct[0]);
    expect(src.nativeSpan(0, 10_000)).toBeNull();
  });

  it("refuses rates it cannot divide", () => {
    expect(() => new Resampler(0, OUT, 2)).toThrow();
    expect(() => new Resampler(44_100.5, OUT, 2)).toThrow();
  });
});

describe("resampling with speed", () => {
  it.each([0.5, 2])("a 44.1 kHz tone played like a tape at %s× follows the speed", (speed) => {
    const resampled = new ResampledSource(tone(440, 44_100, 8), new Resampler(44_100, OUT, 2));
    const tape = new Varispeed((k) => k * speed, 2);
    const [left] = renderChunks(tape, resampled, OUT / 4, OUT, 1024);
    const { hz, rms } = measure(left);
    expect(Math.abs(hz - 440 * speed)).toBeLessThan(1);
    expect(Math.abs(rms / (0.5 / Math.SQRT2) - 1)).toBeLessThan(0.01);
  });

  it.each([0.5, 2])("a 44.1 kHz tone keeping its pitch at %s× stays at 440 Hz", (speed) => {
    const resampled = new ResampledSource(tone(440, 44_100, 8), new Resampler(44_100, OUT, 2));
    const stretch = new TimeStretch((k) => k * speed, 2, 0);
    const [left] = renderChunks(stretch, resampled, 0, OUT * 1.5, 1024);
    const { hz, rms } = measure(left.subarray(OUT * 0.25, OUT * 1.25));
    expect(Math.abs(hz - 440)).toBeLessThan(1);
    expect(Math.abs(rms / (0.5 / Math.SQRT2) - 1)).toBeLessThan(0.08);
  });

  it("speed and resampling give the same samples in any chunking", () => {
    const make = () => new Varispeed((k) => k * 0.73, 2);
    const source = () =>
      new ResampledSource(tone(700, 44_100, 8), new Resampler(44_100, OUT, 2), 0, 5 * OUT);
    const whole = renderChunks(make(), source(), 0, OUT * 2, OUT * 2);
    const parts = renderChunks(make(), source(), 0, OUT * 2, 128);
    expect(parts[0]).toEqual(whole[0]);
    const stretch = () => new TimeStretch((k) => k * 1.7, 2, 0);
    expect(renderChunks(stretch(), source(), 0, OUT, 1024)[0]).toEqual(
      renderChunks(stretch(), source(), 0, OUT, 333)[0],
    );
  });

  it("a beep at source time t is heard at the time the speed's map gives", () => {
    // A 20 ms 1 kHz beep at 1 s of a 44.1 kHz source, played at 0.5×: heard around 2 s.
    const rate = 44_100;
    const beep: SampleSource = {
      read(start, out, n) {
        for (let i = 0; i < n; i++) {
          const s = start + i;
          const v =
            s >= rate && s < rate + rate / 50 ? 0.5 * Math.sin((2 * Math.PI * 1000 * s) / rate) : 0;
          (out[0] as Float32Array)[i] = v;
          (out[1] as Float32Array)[i] = v;
        }
      },
    };
    const resampled = new ResampledSource(beep, new Resampler(rate, OUT, 2));
    const [left] = renderChunks(new Varispeed((k) => k * 0.5, 2), resampled, 0, OUT * 3, 1024);
    let energy = 0;
    let moment = 0;
    for (let i = 0; i < left.length; i++) {
      energy += (left[i] as number) ** 2;
      moment += (left[i] as number) ** 2 * i;
    }
    // The beep's middle is at source 1.01 s, so at 2.02 s on the timeline.
    expect(Math.abs(moment / energy / OUT - 2.02)).toBeLessThan(0.0005);
  });
});
