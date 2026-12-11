// The main thread's side of proxies (S9.1): one worker, one transcode at a time. `make` returns a
// task in the shape of core's job protocol (progress, cancel, a typed end), so the editor starts
// it through its jobs list. A worker that dies ends its job as failed and is replaced.

import type { MediaInput } from "./protocol";
import type { ProxyResult } from "./proxy-transcode";
import type { ProxyRequest, ProxyResponse } from "./proxy-worker";
import { superviseWorker, type Supervised } from "./supervise";

export type ProxyJobResult =
  | { ok: true; value: ProxyResult }
  | { ok: false; reason: "cancelled" }
  | { ok: false; reason: "failed"; message: string };

export interface ProxyTask {
  readonly done: Promise<ProxyJobResult>;
  cancel(): void;
}

export interface Proxies {
  /**
   * Transcodes `file` into the file behind `target` (created by the caller). Jobs wait their
   * turn: one runs at a time. `report` gets frames done of the frames in all.
   */
  make(
    file: MediaInput,
    target: FileSystemFileHandle,
    report: (progress: { done: number; total: number }) => void,
    options?: { seconds?: number },
  ): ProxyTask;
  /** Whether a file is all-intra, and its longest keyframe gap in seconds (first packets). */
  gop(file: Blob): Promise<{ intra: boolean; longestGap: number }>;
  /** Holds transcodes between frames while true (the preview plays on a low-spec device). */
  hold(held: boolean): void;
  close(): void;
}

interface Pending {
  request: ProxyRequest;
  report?: (progress: { done: number; total: number }) => void;
  resolve(response: ProxyResponse): void;
}

export function createProxies(): Proxies {
  let next = 1;
  let worker: Worker | null = null;
  let watch: Supervised | null = null;
  let closed = false;
  let held = false;
  const pending = new Map<number, Pending>();
  /** Transcodes run one after another. */
  let queue: Promise<unknown> = Promise.resolve();

  const ensure = (): Worker => {
    if (worker) return worker;
    const w = new Worker(new URL("./proxy-worker.ts", import.meta.url), {
      type: "module",
      name: "proxy",
    });
    watch = superviseWorker(w, {
      name: "proxy",
      // A long encode keeps the worker busy between awaits only briefly; it answers in time.
      timeoutMs: 60_000,
      onFailure: (reason) => {
        w.terminate();
        if (worker === w) {
          worker = null;
          watch = null;
        }
        for (const [id, job] of pending) {
          pending.delete(id);
          job.resolve({ id, kind: "failed", message: reason });
        }
      },
    });
    w.addEventListener("message", (event: MessageEvent<ProxyResponse>) => {
      const response = event.data;
      const job = pending.get(response.id);
      if (!job) return;
      if (response.kind === "progress") {
        job.report?.({ done: response.done, total: response.total });
        return;
      }
      pending.delete(response.id);
      job.resolve(response);
    });
    worker = w;
    if (held) w.postMessage({ id: 0, kind: "hold", held } satisfies ProxyRequest);
    return w;
  };

  const send = (
    request: ProxyRequest,
    report?: (progress: { done: number; total: number }) => void,
  ): Promise<ProxyResponse> =>
    new Promise((resolve) => {
      if (closed) {
        resolve({ id: request.id, kind: "failed", message: "Proxies are closed." });
        return;
      }
      pending.set(request.id, { request, ...(report ? { report } : {}), resolve });
      ensure().postMessage(request);
    });

  return {
    make(file, target, report, options = {}) {
      const id = next++;
      let cancelled = false;
      const done = (queue = queue.then(async (): Promise<ProxyJobResult> => {
        if (cancelled) return { ok: false, reason: "cancelled" };
        const response = await send(
          {
            id,
            kind: "make",
            file,
            target,
            ...(options.seconds === undefined ? {} : { seconds: options.seconds }),
          },
          report,
        );
        switch (response.kind) {
          case "made":
            return { ok: true, value: response.result };
          case "cancelled":
            return { ok: false, reason: "cancelled" };
          case "failed":
            return { ok: false, reason: "failed", message: response.message };
          default:
            return {
              ok: false,
              reason: "failed",
              message: "Unexpected answer from the proxy worker.",
            };
        }
      })) as Promise<ProxyJobResult>;
      return {
        done,
        cancel() {
          cancelled = true;
          worker?.postMessage({ id, kind: "cancel" } satisfies ProxyRequest);
        },
      };
    },
    async gop(file) {
      const response = await send({ id: next++, kind: "gop", file });
      return response.kind === "gop"
        ? { intra: response.intra, longestGap: response.longestGap }
        : { intra: false, longestGap: 0 };
    },
    hold(value) {
      if (value === held) return;
      held = value;
      worker?.postMessage({ id: 0, kind: "hold", held } satisfies ProxyRequest);
    },
    close() {
      closed = true;
      watch?.dispose();
      worker?.terminate();
      worker = null;
      for (const [id, job] of pending) job.resolve({ id, kind: "cancelled" });
      pending.clear();
    },
  };
}
