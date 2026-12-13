// The main thread's side of beat and speech detection (S8.4, S8.3): one worker, made on first use,
// ended by `close`. `find` and `findSpeech` give a task in the shape of core's job protocol.

import type { JobProgress, JobResult, JobTask } from "@renderly/core";
import { superviseWorker, type Supervised } from "@renderly/media";
import type { BeatAnalysis, SpeechAnalysis } from "./beat-analysis";
import type { BeatRequest, BeatResponse } from "./beat-worker";

export interface BeatFinder {
  /** Finds the beats of `file`'s audio stream; `report` gets seconds done of seconds in all. */
  find(file: Blob, stream: number, report: (progress: JobProgress) => void): JobTask<BeatAnalysis>;
  /** Finds when somebody speaks in `file`'s audio stream; `report` as for `find`. */
  findSpeech(
    file: Blob,
    stream: number,
    report: (progress: JobProgress) => void,
  ): JobTask<SpeechAnalysis>;
  close(): void;
}

type Found = BeatAnalysis | SpeechAnalysis;

export function createBeatFinder(): BeatFinder {
  let next = 1;
  let worker: Worker | null = null;
  let watch: Supervised | null = null;
  const pending = new Map<
    number,
    { report(p: JobProgress): void; end(result: JobResult<Found>): void }
  >();

  const stop = (result: JobResult<Found>) => {
    watch?.dispose();
    worker?.terminate();
    worker = null;
    watch = null;
    const ended = [...pending.values()];
    pending.clear();
    for (const job of ended) job.end(result);
  };

  const ensure = (): Worker => {
    if (worker) return worker;
    const w = new Worker(new URL("./beat-worker.ts", import.meta.url), {
      type: "module",
      name: "beats",
    });
    worker = w;
    watch = superviseWorker(w, {
      name: "beats",
      // The end of a very long file is worked out in one go.
      timeoutMs: 60_000,
      onFailure: (message) => {
        if (worker === w) stop({ ok: false, reason: "failed", message });
      },
    });
    w.addEventListener("message", (event: MessageEvent<BeatResponse>) => {
      const response = event.data;
      const job = pending.get(response.id);
      if (!job) return;
      if (response.kind === "progress") {
        job.report({ done: response.done, total: response.total });
        return;
      }
      pending.delete(response.id);
      if (response.kind === "found") job.end({ ok: true, value: response.result });
      else if (response.kind === "cancelled") job.end({ ok: false, reason: "cancelled" });
      else job.end({ ok: false, reason: "failed", message: response.message });
    });
    return w;
  };

  const find = <T extends Found>(
    what: "beats" | "speech",
    file: Blob,
    stream: number,
    report: (progress: JobProgress) => void,
  ): JobTask<T> => {
    const id = next++;
    const done = new Promise<JobResult<T>>((end) => {
      // The worker answers a request for `what` with what that finds.
      pending.set(id, { report, end: (result) => end(result as JobResult<T>) });
      ensure().postMessage({ id, kind: "find", what, file, stream } satisfies BeatRequest);
    });
    return {
      done,
      cancel: () => worker?.postMessage({ id, kind: "cancel" } satisfies BeatRequest),
    };
  };

  return {
    find: (file, stream, report) => find("beats", file, stream, report),
    findSpeech: (file, stream, report) => find("speech", file, stream, report),
    close: () => stop({ ok: false, reason: "cancelled" }),
  };
}
