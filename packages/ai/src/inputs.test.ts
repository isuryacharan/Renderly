import { chunkKey, INPUT_CHUNK, type FromInputHost, type InputChunkId } from "@renderly/media";
import type { AnalysisCache, AnalysisKey } from "@renderly/storage";
import { canonicalJson, keyMaterial } from "@renderly/storage";
import { describe, expect, it } from "vitest";
import { InputService, type InputServiceOptions } from "./inputs";
import type { FromVision, ToVision } from "./vision-protocol";

const FRAMES = 15;

/** A worker that answers with the chunk's number, and counts the frames it "ran". */
class FakeWorker {
  onmessage: ((event: MessageEvent<FromVision>) => void) | null = null;
  asked: string[] = [];
  terminate() {}
  postMessage({ id, request }: ToVision) {
    this.asked.push(`${request.media}/${request.chunk}`);
    setTimeout(() =>
      this.onmessage?.({
        data: {
          id,
          ok: true,
          packed: Uint8Array.of(request.chunk),
          frames: FRAMES,
          runs: FRAMES,
          ms: 1,
          device: "wasm",
        },
      } as MessageEvent<FromVision>),
    );
  }
}

function fakeCache() {
  const kept = new Map<string, Uint8Array>();
  const name = (key: AnalysisKey) =>
    key.media.fingerprint.head + canonicalJson(keyMaterial(key) as never);
  return {
    kept,
    getBytes: (key: AnalysisKey) => Promise.resolve(kept.get(name(key)) ?? null),
    putBytes: (key: AnalysisKey, value: Uint8Array) => {
      kept.set(name(key), value);
      return Promise.resolve(true);
    },
  };
}

function setup(options: Partial<InputServiceOptions> = {}, cache = fakeCache()) {
  const worker = new FakeWorker();
  const service = new InputService({
    media: (id) => ({
      file: new Blob(),
      fingerprint: { size: 1, modified: 1, head: id === "copy" ? "a" : id },
    }),
    cache: () => cache as unknown as AnalysisCache,
    installed: () => true,
    createWorker: () => worker as unknown as Worker,
    runtime: { mjs: "", wasm: "" },
    ...options,
  });
  const consumer = () => {
    const { port1, port2 } = new MessageChannel();
    service.connect(port1);
    const got: FromInputHost[] = [];
    const listeners = new Set<() => void>();
    port2.onmessage = (event: MessageEvent<FromInputHost>) => {
      got.push(event.data);
      for (const listener of listeners) listener();
    };
    const until = (n: number) =>
      new Promise<void>((resolve) => {
        const check = () => {
          if (got.length < n) return;
          listeners.delete(check);
          resolve();
        };
        listeners.add(check);
        check();
      });
    return {
      got,
      until,
      want: (...chunks: InputChunkId[]) => port2.postMessage({ type: "want", chunks }),
      close: () => port2.close(),
    };
  };
  return { worker, service, consumer, cache };
}

const of = (chunk: number, media = "a"): InputChunkId => ({ input: "personMask", media, chunk });

describe("InputService", () => {
  it("runs the model once a source frame however many want it", async () => {
    const { worker, service, consumer } = setup();
    const a = consumer();
    const b = consumer();
    // Two effects in one renderer ask for the same chunks, and so does an export.
    a.want(of(0), of(0), of(1));
    b.want(of(0), of(1));
    await Promise.all([a.until(2), b.until(2)]);
    expect(worker.asked).toEqual(["a/0", "a/1"]);
    expect(service.stats).toMatchObject({ chunks: 2, frames: 2 * FRAMES, runs: 2 * FRAMES });
    expect(a.got.map((m) => m.type === "chunk" && chunkKey(m.id))).toEqual(
      [of(0), of(1)].map(chunkKey),
    );
    a.close();
    b.close();
    service.dispose();
  });

  it("finds results again after reopening, for the same file under any id", async () => {
    const cache = fakeCache();
    const first = setup({}, cache);
    const a = first.consumer();
    a.want(of(3));
    await a.until(1);
    first.service.dispose();
    const second = setup({ installed: () => false }, cache);
    const b = second.consumer();
    b.want(of(3, "copy"));
    await b.until(1);
    expect(b.got[0]).toMatchObject({ type: "chunk", packed: Uint8Array.of(3) });
    expect(second.worker.asked).toEqual([]);
    expect(second.service.stats.fromCache).toBe(1);
    a.close();
    b.close();
    second.service.dispose();
  });

  it("forgets what a newer list leaves out", async () => {
    const { worker, service, consumer } = setup();
    const a = consumer();
    a.want(of(0), of(1), of(2));
    a.want(of(9));
    await a.until(1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(worker.asked.at(-1)).toBe("a/9");
    expect(worker.asked).not.toContain("a/2");
    a.close();
    service.dispose();
  });

  it("says why an input cannot be had, and asks again once told of a change", async () => {
    let installed = false;
    const { service, consumer } = setup({ installed: () => installed });
    const a = consumer();
    a.want(of(0), { input: "depth", media: "a", chunk: 0 });
    await a.until(2);
    const reasons = a.got.map((m) => m.type === "unavailable" && m.reason);
    expect(reasons).toContain("MODNet person matting is not downloaded");
    expect(reasons).toContain("This version of Renderly has no depth model yet.");
    expect(service.availability("personMask")).toBe("absent");
    installed = true;
    service.changed();
    await a.until(3);
    expect(a.got[2]).toEqual({ type: "changed" });
    expect(service.availability("personMask")).toBe("ready");
    a.close();
    service.dispose();
  });

  it("prepares a stretch as a job and can be cancelled", async () => {
    const { worker, service } = setup();
    const seen: number[] = [];
    const job = service.prepare("personMask", "a", 0, INPUT_CHUNK * 3)((p) => seen.push(p.done));
    expect(await job.done).toEqual({ ok: true, value: undefined });
    expect(worker.asked).toEqual(["a/0", "a/1", "a/2"]);
    expect(seen).toEqual([0, 1, 2, 3]);
    const other = service.prepare("personMask", "a", 0, INPUT_CHUNK * 90)(() => {});
    other.cancel();
    expect(await other.done).toEqual({ ok: false, reason: "cancelled" });
    service.dispose();
  });
});
