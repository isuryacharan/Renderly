// Worker supervision (decision 0022): tells when a worker has died so its owner can start a new
// one, restore its state and say what was lost. A worker is taken as dead when
// - it reports an uncaught error (Chromium also ends a worker that reaches its memory limit this
//   way: "Worker terminated due to reaching memory limit"), or
// - it stops answering the heartbeat: a ping on a port of its own every few seconds, answered by
//   `serveHeartbeat` in the worker. Only time while the page is visible counts, since a hidden
//   page's timers are slowed; the limit is long (tens of seconds) because a software GPU or a
//   long WebAssembly call can hold a healthy worker for a while.
//
// The owner is told once (`onFailure`) and the worker is terminated. Restarting is the owner's
// job, since only it knows the state to restore.

/** The message a worker receives to start answering the heartbeat. */
export const HEARTBEAT = "renderly:heartbeat";

/** How often the heartbeat asks, in ms. */
const PING_MS = 2000;

/**
 * Tests only: a `heartbeat=<ms>` query parameter on the page shortens every worker's heartbeat
 * limit, so a worker killed by a test is noticed in seconds.
 */
export function testHeartbeatMs(): number | null {
  const value = new URLSearchParams(globalThis.location?.search ?? "").get("heartbeat");
  const ms = Number(value);
  return value !== null && Number.isFinite(ms) && ms > 0 ? ms : null;
}

export interface Supervised {
  /** True once the worker was found dead. */
  readonly failed: boolean;
  /** Tests only: ends the worker the way a crash does (silently); the heartbeat notices. */
  kill(): void;
  /** Stops watching (the owner is ending the worker on purpose). */
  dispose(): void;
}

export interface SuperviseOptions {
  /** A short name for messages: "render", "decode", "export"... */
  name: string;
  /** Called once, with a reason in plain words, when the worker is found dead. */
  onFailure(reason: string): void;
  /** Visible time without an answer before the worker counts as dead. Default 30 s. */
  timeoutMs?: number;
}

/** Watches `worker` (see the top of this file). Call before the worker gets other messages. */
export function superviseWorker(worker: Worker, options: SuperviseOptions): Supervised {
  const timeoutMs = testHeartbeatMs() ?? options.timeoutMs ?? 30_000;
  const doc = (globalThis as { document?: Document }).document;
  const visible = () => !doc || doc.visibilityState === "visible";
  let failed = false;
  let disposed = false;
  let lastAnswer = performance.now();
  /** Visible time since the last answer. */
  let silentMs = 0;
  let lastCheck = performance.now();

  const channel = new MessageChannel();
  channel.port1.onmessage = () => {
    lastAnswer = performance.now();
    silentMs = 0;
  };
  worker.postMessage({ type: HEARTBEAT }, [channel.port2]);

  const fail = (reason: string) => {
    if (failed || disposed) return;
    failed = true;
    stop();
    worker.terminate();
    options.onFailure(reason);
  };
  const onError = (event: ErrorEvent) => {
    // Shown here once instead of as an uncaught error of the page.
    event.preventDefault();
    console.error(`The ${options.name} worker failed:`, event.message || event);
    fail(event.message || `The ${options.name} worker stopped`);
  };
  worker.addEventListener("error", onError);
  const timer = setInterval(() => {
    const now = performance.now();
    if (visible()) silentMs += now - lastCheck;
    lastCheck = now;
    if (silentMs > timeoutMs && now - lastAnswer > timeoutMs)
      fail(`The ${options.name} worker stopped answering`);
    else channel.port1.postMessage(0);
  }, PING_MS);
  const onVisibility = () => {
    lastCheck = performance.now();
  };
  doc?.addEventListener("visibilitychange", onVisibility);

  function stop(): void {
    clearInterval(timer);
    worker.removeEventListener("error", onError);
    doc?.removeEventListener("visibilitychange", onVisibility);
    channel.port1.close();
  }

  return {
    get failed() {
      return failed;
    },
    kill() {
      // Silent, as a crashed worker is: the heartbeat finds it.
      worker.terminate();
    },
    dispose() {
      disposed = true;
      stop();
    },
  };
}

interface WorkerScope {
  addEventListener(type: "message", listener: (event: MessageEvent) => void): void;
}

/**
 * In a worker: answers the heartbeat. Call first thing in the worker's entry, before any message
 * handler is set, so the heartbeat's own message never reaches the worker's handlers.
 */
export function serveHeartbeat(scope: WorkerScope): void {
  scope.addEventListener("message", (event: MessageEvent) => {
    const data = event.data as { type?: unknown } | null;
    if (data?.type !== HEARTBEAT) return;
    event.stopImmediatePropagation();
    const port = event.ports[0];
    if (port) port.onmessage = () => port.postMessage(0);
  });
}
