// Worker for proxies (S9.1): transcodes one file at a time into a proxy file it is given a handle
// to, and measures the keyframe spacing of a file from its packets' metadata.

import { ALL_FORMATS, BlobSource, EncodedPacketSink, Input } from "mediabunny";
import { isAllIntra, longestKeyGap } from "./proxy";
import {
  ProxyCancelled,
  transcodeProxy,
  type ProxyOptions,
  type ProxyResult,
} from "./proxy-transcode";
import type { MediaInput } from "./protocol";
import { serveHeartbeat } from "./supervise";

export type ProxyRequest =
  | {
      id: number;
      kind: "make";
      file: MediaInput;
      target: FileSystemFileHandle;
      options?: Pick<ProxyOptions, "seconds" | "range" | "box" | "prefix">;
    }
  | { id: number; kind: "cancel" }
  /** Holds every transcode between frames, or lets them go on (decision 0048, low tier). */
  | { id: number; kind: "hold"; held: boolean }
  | { id: number; kind: "gop"; file: Blob };

export type ProxyResponse =
  | { id: number; kind: "progress"; done: number; total: number }
  | { id: number; kind: "made"; result: ProxyResult }
  | { id: number; kind: "cancelled" }
  | { id: number; kind: "failed"; message: string }
  | { id: number; kind: "gop"; intra: boolean; longestGap: number };

/** Packets read to judge a file's keyframe spacing. */
const GOP_PACKETS = 240;

serveHeartbeat(self);

const cancelled = new Set<number>();
let held = false;
const post = (response: ProxyResponse) => postMessage(response);

async function measureGop(file: Blob): Promise<{ intra: boolean; longestGap: number }> {
  const media = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    const video = await media.getPrimaryVideoTrack();
    if (!video) return { intra: false, longestGap: 0 };
    const sink = new EncodedPacketSink(video);
    const packets: { timestamp: number; key: boolean }[] = [];
    let packet = await sink.getFirstPacket({ metadataOnly: true });
    while (packet && packets.length < GOP_PACKETS) {
      packets.push({ timestamp: packet.timestamp, key: packet.type === "key" });
      packet = await sink.getNextPacket(packet, { metadataOnly: true });
    }
    return {
      intra: isAllIntra(packets.map((p) => p.key)),
      longestGap: longestKeyGap(packets),
    };
  } finally {
    media.dispose();
  }
}

addEventListener("message", (event: MessageEvent<ProxyRequest>) => {
  const request = event.data;
  if (request.kind === "cancel") {
    cancelled.add(request.id);
    return;
  }
  if (request.kind === "hold") {
    held = request.held;
    return;
  }
  if (request.kind === "gop") {
    void measureGop(request.file).then(
      (gop) => post({ id: request.id, kind: "gop", ...gop }),
      () => post({ id: request.id, kind: "gop", intra: false, longestGap: 0 }),
    );
    return;
  }
  const { id, file, target, options } = request;
  void (async () => {
    try {
      const writable = await target.createWritable();
      let lastReport = 0;
      const result = await transcodeProxy(file, writable, {
        cancelled: () => cancelled.has(id),
        held: () => held,
        ...options,
        report: ({ done, total }) => {
          const now = performance.now();
          if (now - lastReport < 100 && done < total) return;
          lastReport = now;
          post({ id, kind: "progress", done, total });
        },
      });
      post({ id, kind: "made", result });
    } catch (error) {
      if (error instanceof ProxyCancelled) post({ id, kind: "cancelled" });
      else
        post({
          id,
          kind: "failed",
          message: error instanceof Error ? error.message : String(error),
        });
    } finally {
      cancelled.delete(id);
    }
  })();
});
