// The main thread's side of beat detection (S8.4): one worker, made on first use, ended by
// `close`. `find` gives a task in the shape of core's job protocol.

import type { JobProgress, JobResult, JobTask } from "@renderly/core";
import { superviseWorker, type Supervised } from "@renderly/media";
import type { BeatAnalysis } from "./beat-analysis";
import type { BeatRequest, BeatResponse } from "./beat-worker";

export interface BeatFinder {
  /** Finds the beats of `file`'s audio stream; `report` gets seconds done of seconds in all. */
  find(file: Blob, stream: number, report: (progress: JobProgress) => void): JobTask<BeatAnalysis>;
  close(): void;
}

export function createBeatFinder(): BeatFinder {
  let next = 1;
  let worker: Worker | null = null;
  let watch: Supervised | null = null;
  const pending = new Map<
    number,
    { report(p: JobProgress): void; end(result: JobResult<BeatAnalysis>): void }
  >();

  const stop = (result: JobResult<BeatAnalysis>) => {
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

  return {
    find(file, stream, report) {
      const id = next++;
      const done = new Promise<JobResult<BeatAnalysis>>((end) => {
        pending.set(id, { report, end });
        ensure().postMessage({ id, kind: "find", file, stream } satisfies BeatRequest);
      });
      return {
        done,
        cancel: () => worker?.postMessage({ id, kind: "cancel" } satisfies BeatRequest),
      };
    },
    close: () => stop({ ok: false, reason: "cancelled" }),
  };
}
