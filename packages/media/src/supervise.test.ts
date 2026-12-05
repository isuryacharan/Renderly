import { afterEach, describe, expect, it, vi } from "vitest";
import { HEARTBEAT, serveHeartbeat, superviseWorker } from "./supervise";

/** A stand-in worker: its "inside" answers the heartbeat through `serveHeartbeat` unless hung. */
function fakeWorker(options: { answers: boolean }) {
  const listeners = new Map<string, ((event: unknown) => void)[]>();
  const inside: ((event: MessageEvent) => void)[] = [];
  let terminated = false;
  const other: unknown[] = [];
  serveHeartbeat({ addEventListener: (_type, listener) => inside.push(listener) });
  // The worker's own handler, after the heartbeat's: it must never see the heartbeat message.
  inside.push((event) => other.push(event.data));
  const worker = {
    addEventListener(type: string, listener: (event: unknown) => void) {
      listeners.set(type, [...(listeners.get(type) ?? []), listener]);
    },
    removeEventListener(type: string, listener: (event: unknown) => void) {
      listeners.set(
        type,
        (listeners.get(type) ?? []).filter((l) => l !== listener),
      );
    },
    postMessage(data: unknown, transfer: MessagePort[] = []) {
      if (!options.answers || terminated) return;
      let stopped = false;
      const event = {
        data,
        ports: transfer,
        stopImmediatePropagation: () => (stopped = true),
      } as unknown as MessageEvent;
      for (const listener of inside) {
        if (stopped) break;
        listener(event);
      }
    },
    terminate() {
      terminated = true;
    },
    error(message: string) {
      for (const listener of listeners.get("error") ?? [])
        listener({ message, preventDefault() {} });
    },
    get terminated() {
      return terminated;
    },
    other,
  };
  return worker;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("superviseWorker", () => {
  it("reports an uncaught error once and ends the worker", () => {
    const worker = fakeWorker({ answers: true });
    const failures: string[] = [];
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const watch = superviseWorker(worker as unknown as Worker, {
      name: "test",
      onFailure: (reason) => failures.push(reason),
    });
    worker.error("Worker terminated due to reaching memory limit: JS heap out of memory");
    worker.error("again");
    expect(failures).toEqual([
      "Worker terminated due to reaching memory limit: JS heap out of memory",
    ]);
    expect(watch.failed).toBe(true);
    expect(worker.terminated).toBe(true);
    expect(worker.other).toEqual([]);
    errors.mockRestore();
    watch.dispose();
  });

  it("finds a worker that stops answering, and leaves one that answers", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance"] });
    const failures: string[] = [];
    const silent = fakeWorker({ answers: false });
    const healthy = fakeWorker({ answers: true });
    const a = superviseWorker(silent as unknown as Worker, {
      name: "silent",
      onFailure: (reason) => failures.push(`silent: ${reason}`),
      timeoutMs: 10_000,
    });
    const b = superviseWorker(healthy as unknown as Worker, {
      name: "healthy",
      onFailure: (reason) => failures.push(`healthy: ${reason}`),
      timeoutMs: 10_000,
    });
    for (let i = 0; i < 10; i++) {
      await vi.advanceTimersByTimeAsync(2000);
      // Let the healthy worker's answers arrive over the real message channel.
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    expect(failures).toEqual(["silent: The silent worker stopped answering"]);
    expect(a.failed).toBe(true);
    expect(b.failed).toBe(false);
    expect(healthy.other).toEqual([]);
    a.dispose();
    b.dispose();
  });

  it("says nothing after dispose", () => {
    const worker = fakeWorker({ answers: true });
    const failures: string[] = [];
    const watch = superviseWorker(worker as unknown as Worker, {
      name: "test",
      onFailure: (reason) => failures.push(reason),
    });
    watch.dispose();
    worker.error("late");
    expect(failures).toEqual([]);
  });

  it("names its message so workers can tell it apart", () => {
    expect(HEARTBEAT).toBe("renderly:heartbeat");
  });
});
