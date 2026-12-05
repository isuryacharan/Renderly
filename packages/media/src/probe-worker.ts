// Worker for probing files on import and computing waveform peaks. Files are posted as Blobs (a
// File from a picker or a handle), which the worker reads by range.

import { computePeaks, type PeaksChunk } from "./peaks";
import { probe, type ProbeOptions, type ProbeResult } from "./probe";
import { serveHeartbeat } from "./supervise";

export type ProbeRequest =
  | { id: number; kind?: "probe"; file: Blob; options?: ProbeOptions }
  /** Streams the peaks of the file's audio stream `stream` back in chunks, then a final reply. */
  | { id: number; kind: "peaks"; file: Blob; stream?: number }
  | { id: number; kind: "cancel" };

export type ProbeResponse =
  | { id: number; kind?: "probe"; result: ProbeResult }
  | { id: number; kind: "peaks-chunk"; chunk: PeaksChunk }
  | { id: number; kind: "peaks-done"; length: number; error?: string };

serveHeartbeat(self);

const cancelled = new Set<number>();

addEventListener("message", (event: MessageEvent<ProbeRequest>) => {
  const request = event.data;
  if (request.kind === "cancel") {
    cancelled.add(request.id);
    return;
  }
  if (request.kind === "peaks") {
    const { id, file, stream } = request;
    void computePeaks(
      file,
      (chunk) =>
        postMessage({ id, kind: "peaks-chunk", chunk } satisfies ProbeResponse, {
          transfer: [chunk.peaks.buffer as ArrayBuffer],
        }),
      { ...(stream === undefined ? {} : { stream }), cancelled: () => cancelled.has(id) },
    ).then(
      ({ length }) => postMessage({ id, kind: "peaks-done", length } satisfies ProbeResponse),
      (error: unknown) =>
        postMessage({
          id,
          kind: "peaks-done",
          length: 0,
          error: error instanceof Error ? error.message : String(error),
        } satisfies ProbeResponse),
    );
    return;
  }
  const { id, file, options } = request;
  void probe(file, options).then(
    (result) => postMessage({ id, result } satisfies ProbeResponse),
    (error: unknown) =>
      postMessage({
        id,
        result: {
          ok: false,
          reason: "unreadable",
          detail: error instanceof Error ? error.message : String(error),
          head: "",
        },
      } satisfies ProbeResponse),
  );
});
