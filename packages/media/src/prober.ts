// A small pool of probe workers. Import hands it many files at once; each worker probes one at a
// time, so a folder of hundreds of files never opens hundreds of readers. The same workers compute
// waveform peaks, streamed back in chunks.
//
// The pool's size comes from the device profile (decision 0022). A worker that dies (supervise.ts)
// is replaced at once and its jobs are sent again to the new one, once: a file that kills a
// reader twice is reported as unreadable, with the reason, instead of hanging the import.

import { budgets } from "./device";
import type { PeaksChunk } from "./peaks";
import type { ProbeOptions, ProbeResult } from "./probe";
import type { ProbeRequest, ProbeResponse } from "./probe-worker";
import { superviseWorker, type Supervised } from "./supervise";

export interface PeaksJob {
  /** Resolves with the file's length in peaks (0: no sound), or rejects. */
  readonly done: Promise<number>;
  cancel(): void;
}

export interface Prober {
  probe(file: Blob, options?: ProbeOptions): Promise<ProbeResult>;
  /** Computes a file's waveform peaks, handing each chunk to `onChunk` as it is ready. */
  peaks(file: Blob, onChunk: (chunk: PeaksChunk) => void, stream?: number): PeaksJob;
  /** Called when a worker died and was replaced (the reason in words). */
  onRestart(listener: (reason: string) => void): void;
  /** Jobs sent and not answered yet. */
  readonly pending: number;
  /** Tests only: ends the busiest worker the way a crash does. */
  testKill(): void;
  close(): void;
}

interface Job {
  request: ProbeRequest;
  answer(response: ProbeResponse): void;
  /** Gives up on the job: the worker died twice while on it. */
  abandon(reason: string): void;
  attempts: number;
}

interface Member {
  worker: Worker;
  watch: Supervised;
  jobs: Set<number>;
}

export function createProber(workers = budgets().probeWorkers): Prober {
  const jobs = new Map<number, Job>();
  const restartListeners: ((reason: string) => void)[] = [];
  let next = 0;
  let closed = false;

  const start = (): Member => {
    const worker = new Worker(new URL("./probe-worker.ts", import.meta.url), {
      type: "module",
      name: "probe",
    });
    const member: Member = {
      worker,
      jobs: new Set(),
      watch: superviseWorker(worker, {
        name: "probe",
        onFailure: (reason) => replace(member, reason),
      }),
    };
    worker.addEventListener("message", (event: MessageEvent<ProbeResponse>) => {
      const response = event.data;
      const job = jobs.get(response.id);
      if (response.kind !== "peaks-chunk") {
        member.jobs.delete(response.id);
        jobs.delete(response.id);
      }
      job?.answer(response);
    });
    return member;
  };
  const pool: Member[] = Array.from({ length: Math.max(1, workers) }, start);

  /** A dead worker: a new one takes its place and its jobs (each once more). */
  function replace(dead: Member, reason: string): void {
    if (closed) return;
    const index = pool.indexOf(dead);
    const fresh = start();
    if (index >= 0) pool[index] = fresh;
    for (const id of dead.jobs) {
      const job = jobs.get(id);
      if (!job) continue;
      if (job.attempts >= 2) {
        jobs.delete(id);
        job.abandon(reason);
        continue;
      }
      job.attempts++;
      fresh.jobs.add(id);
      fresh.worker.postMessage(job.request);
    }
    dead.jobs.clear();
    for (const listener of restartListeners) listener(reason);
  }

  /** The least busy worker takes the next job. */
  const take = () => pool.reduce((a, b) => (a.jobs.size <= b.jobs.size ? a : b));
  const send = (job: Job) => {
    const id = job.request.id;
    jobs.set(id, job);
    const member = take();
    member.jobs.add(id);
    member.worker.postMessage(job.request);
    return member;
  };

  return {
    probe(file, options) {
      const id = next++;
      return new Promise((resolve) => {
        send({
          request: { id, file, ...(options ? { options } : {}) },
          attempts: 1,
          answer: (response) => {
            if (!response.kind || response.kind === "probe") resolve(response.result);
          },
          abandon: (reason) =>
            resolve({
              ok: false,
              reason: "unreadable",
              detail: `The file reader stopped on this file twice (${reason}).`,
              head: "",
            }),
        });
      });
    },
    peaks(file, onChunk, stream) {
      const id = next++;
      let member: Member | null = null;
      const done = new Promise<number>((resolve, reject) => {
        member = send({
          request: { id, kind: "peaks", file, ...(stream === undefined ? {} : { stream }) },
          attempts: 1,
          answer: (response) => {
            if (response.kind === "peaks-chunk") onChunk(response.chunk);
            else if (response.kind === "peaks-done") {
              if (response.error) reject(new Error(response.error));
              else resolve(response.length);
            }
          },
          abandon: (reason) => reject(new Error(`The file reader stopped twice (${reason})`)),
        });
      });
      return {
        done,
        cancel: () => {
          // The job may have moved to a new worker since.
          const owner = pool.find((m) => m.jobs.has(id)) ?? member;
          owner?.worker.postMessage({ id, kind: "cancel" } satisfies ProbeRequest);
        },
      };
    },
    onRestart: (listener) => void restartListeners.push(listener),
    get pending() {
      return jobs.size;
    },
    testKill: () => pool.reduce((a, b) => (a.jobs.size >= b.jobs.size ? a : b)).watch.kill(),
    close() {
      closed = true;
      for (const member of pool) {
        member.watch.dispose();
        member.worker.terminate();
      }
      for (const job of jobs.values())
        job.answer({
          id: -1,
          result: { ok: false, reason: "unreadable", detail: "The import was closed.", head: "" },
        });
      jobs.clear();
    },
  };
}
