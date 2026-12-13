// Writes a voice-over take to the project folder while it is recorded (S8.4): drains the
// microphone's shared ring into short closed part files, then joins them into one WAV file. The
// page only holds the ring, however long the take is.

import { AudioRing } from "@renderly/audio/ring";
import { serveHeartbeat } from "@renderly/media";
import { finishTake, TakeWriter, type Dir, type TakeInfo } from "@renderly/storage";

export type ToTakeWriter =
  | { type: "start"; project: Dir; info: TakeInfo; ring: SharedArrayBuffer; capacity: number }
  | { type: "offset"; offset: number };

export type FromTakeWriter =
  /** Every sample is on disk and joined; null when there were none. */
  | { type: "finished"; take: Awaited<ReturnType<typeof finishTake>> }
  /** Writing failed (a full disk, a folder gone): what was written before stays. */
  | { type: "failed"; message: string };

serveHeartbeat(self);

const DRAIN_MS = 100;
const post = (message: FromTakeWriter) => postMessage(message);

let offset: number | null = null;
let offsetWritten = false;

async function run(request: Extract<ToTakeWriter, { type: "start" }>): Promise<void> {
  const { project, info, capacity } = request;
  const ring = new AudioRing(request.ring, 1, capacity);
  const chunk = new Float32Array(16_384);
  const planes = [chunk];
  const writer = await TakeWriter.create(project, info);
  for (;;) {
    // Read before the ring: samples written before the mark are then all seen.
    const complete = ring.complete;
    for (let n; (n = ring.read(planes, 0, chunk.length)) > 0;) await writer.append(chunk, n);
    if (offset !== null && !offsetWritten) {
      offsetWritten = true;
      await writer.setOffset(offset);
    }
    if (complete) break;
    await new Promise((resolve) => setTimeout(resolve, DRAIN_MS));
  }
  await writer.flush();
  post({ type: "finished", take: await finishTake(project, info.id) });
}

addEventListener("message", (event: MessageEvent<ToTakeWriter>) => {
  const message = event.data;
  if (message.type === "offset") offset = message.offset;
  else if (message.type === "start")
    run(message).catch((error: unknown) =>
      post({ type: "failed", message: error instanceof Error ? error.message : String(error) }),
    );
});
