import type { TranscribeOptions, TranscribeResult } from "@renderly/ai";
import type { JobProgress, JobResult } from "@renderly/core";
import { describe, expect, it } from "vitest";
import { generateCommand, transcribeSources, type PlannedSource } from "./generate-captions";

const SEC = 705_600_000;

const source = (clip: string, from: number, to: number): PlannedSource => ({
  clip,
  track: "t",
  media: "m",
  stream: 0,
  range: { start: from * SEC, end: to * SEC },
  file: new Blob([]),
  fingerprint: { size: 1, modified: 1, head: "x" },
});

const result = (words: { start: number; end: number; text: string }[]): TranscribeResult => ({
  language: "en",
  words: words.map((w) => ({ ...w, confidence: 1 })),
  model: { id: "whisper-base", hash: "h" },
  device: "wasm",
  cached: false,
});

/** A fake recogniser: each call waits for the test to finish it, reporting progress first. */
function fakeRecogniser() {
  const calls: {
    options: TranscribeOptions;
    finish: (r: JobResult<TranscribeResult>) => void;
    cancelled: boolean;
  }[] = [];
  const transcribe = (options: TranscribeOptions) => (report: (p: JobProgress) => void) => {
    let finish!: (r: JobResult<TranscribeResult>) => void;
    const done = new Promise<JobResult<TranscribeResult>>((resolve) => (finish = resolve));
    const call = { options, finish, cancelled: false };
    calls.push(call);
    const seconds = (options.range!.end - options.range!.start) / SEC;
    report({ done: seconds / 2, total: seconds });
    return {
      done,
      cancel: () => {
        call.cancelled = true;
        finish({ ok: false, reason: "cancelled" });
      },
    };
  };
  return { calls, transcribe };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("transcribeSources", () => {
  it("hears each range in turn with combined progress", async () => {
    const { calls, transcribe } = fakeRecogniser();
    const progress: JobProgress[] = [];
    const job = transcribeSources([source("a", 10, 20), source("b", 0, 30)], {
      language: "en",
      model: "whisper-base",
      transcribe,
    })((p) => progress.push(p));
    await settle();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.options.range).toEqual({ start: 10 * SEC, end: 20 * SEC });
    expect(progress.at(-1)).toEqual({ done: 5, total: 40, detail: "1/2" });
    calls[0]!.finish({ ok: true, value: result([{ start: 11 * SEC, end: 12 * SEC, text: "a" }]) });
    await settle();
    expect(calls).toHaveLength(2);
    expect(progress.at(-1)).toEqual({ done: 25, total: 40, detail: "2/2" });
    calls[1]!.finish({ ok: true, value: result([]) });
    const done = await job.done;
    expect(done.ok && done.value.map((h) => h.source.clip)).toEqual(["a", "b"]);
    expect(progress.at(-1)).toEqual({ done: 40, total: 40 });
  });

  it("a cancel during a clip or between clips stops everything and gives no words", async () => {
    for (const when of ["first", "second"] as const) {
      const { calls, transcribe } = fakeRecogniser();
      const job = transcribeSources([source("a", 0, 10), source("b", 0, 10)], {
        language: "auto",
        model: "whisper-base",
        transcribe,
      })(() => {});
      await settle();
      if (when === "second") {
        calls[0]!.finish({ ok: true, value: result([]) });
        await settle();
      }
      job.cancel();
      expect(await job.done).toEqual({ ok: false, reason: "cancelled" });
      expect(calls.at(-1)!.cancelled).toBe(true);
      expect(calls).toHaveLength(when === "first" ? 1 : 2);
    }
  });

  it("a failure ends the job with its message", async () => {
    const { calls, transcribe } = fakeRecogniser();
    const job = transcribeSources([source("a", 0, 10), source("b", 0, 10)], {
      language: "en",
      model: "whisper-base",
      transcribe,
    })(() => {});
    await settle();
    calls[0]!.finish({ ok: false, reason: "failed", message: "no model" });
    expect(await job.done).toEqual({ ok: false, reason: "failed", message: "no model" });
    expect(calls).toHaveLength(1);
  });
});

describe("generateCommand", () => {
  it("one command for every clip with words; null when nothing was heard", () => {
    const heard = [
      { source: source("a", 0, 10), result: result([{ start: 1, end: 2, text: "hi" }]) },
      { source: source("b", 0, 10), result: result([]) },
    ];
    const command = generateCommand("seq", heard);
    const payload = command?.payload as {
      sequence: string;
      clips: { clip: string; words: unknown[]; language: string }[];
      tracks: string[];
    };
    expect(command?.type).toBe("captions.generate");
    expect(payload.sequence).toBe("seq");
    expect(payload.clips.map((c) => c.clip)).toEqual(["a"]);
    expect(payload.clips[0]!.words).toEqual([{ start: 1, end: 2, text: "hi" }]);
    expect(payload.clips[0]!.language).toBe("en");
    expect(payload.tracks).toHaveLength(1);
    expect(generateCommand("seq", [heard[1]!])).toBeNull();
  });
});
