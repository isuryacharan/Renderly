// Worker for beat detection (S8.4) and speech detection (S8.3): decodes a file and finds its beats,
// or when somebody speaks in it.

import { serveHeartbeat } from "@renderly/media";
import {
  AnalysisCancelled,
  analyseBeats,
  analyseSpeech,
  type BeatAnalysis,
  type SpeechAnalysis,
} from "./beat-analysis";

export type BeatRequest =
  | { id: number; kind: "find"; what: "beats" | "speech"; file: Blob; stream: number }
  | { id: number; kind: "cancel" };

export type BeatResponse =
  | { id: number; kind: "progress"; done: number; total: number }
  | { id: number; kind: "found"; result: BeatAnalysis | SpeechAnalysis }
  | { id: number; kind: "cancelled" }
  | { id: number; kind: "failed"; message: string };

serveHeartbeat(self);

const cancelled = new Set<number>();
const post = (response: BeatResponse) => postMessage(response);

addEventListener("message", (event: MessageEvent<BeatRequest>) => {
  const request = event.data;
  if (request.kind === "cancel") {
    cancelled.add(request.id);
    return;
  }
  if (request.kind !== "find") return; // the heartbeat's port
  const { id, what, file, stream } = request;
  let last = 0;
  const analyse: (
    ...args: Parameters<typeof analyseBeats>
  ) => Promise<BeatAnalysis | SpeechAnalysis> = what === "beats" ? analyseBeats : analyseSpeech;
  void analyse(file, {
    stream,
    cancelled: () => cancelled.has(id),
    report: (done, total) => {
      const now = performance.now();
      if (now - last < 100) return;
      last = now;
      post({ id, kind: "progress", done, total });
    },
  })
    .then(
      (result) => post({ id, kind: "found", result }),
      (error: unknown) =>
        post(
          error instanceof AnalysisCancelled
            ? { id, kind: "cancelled" }
            : {
                id,
                kind: "failed",
                message: error instanceof Error ? error.message : String(error),
              },
        ),
    )
    .finally(() => cancelled.delete(id));
});
