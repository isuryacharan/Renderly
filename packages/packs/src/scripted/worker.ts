// Sandbox prototype 2 (S3.9): the script runs in a worker of its own, made from a `data:` URL.
//
// What fences it in:
// - A `data:` URL worker has an opaque origin: the browser refuses it IndexedDB, Cache Storage
//   and the origin's file system (OPFS), and its requests are cross-origin to the app.
// - Before the script runs, the bootstrap deletes every global that is not part of the language
//   (bootstrap.ts: fetch, XMLHttpRequest, WebSocket, EventSource, importScripts, Worker,
//   BroadcastChannel, indexedDB, caches, navigator, timers, crypto, performance, Date,
//   postMessage, ...), after keeping private references to the few it needs to talk to the host.
// - The function constructors (Function, AsyncFunction, GeneratorFunction,
//   AsyncGeneratorFunction) and eval are taken away before the script's top level runs, and a
//   script whose text contains the word `import` is refused: so no code can be made from strings
//   and no `import()` can reach the network.
// - The host answers only replies with the id it is waiting for; every result is checked
//   (graph.ts) like QuickJS's. A call past its deadline terminates the worker (the only way to
//   stop an infinite loop in another thread); the item is suspended.
//
// What it cannot do (see docs/decisions/0008-scripted-sandbox.md): limit the script's memory (a
// worker has no heap limit a page can set: a blow-up takes the worker, or the tab, down), or
// answer synchronously (every call is a message round trip, so the render path must ask ahead).
// In production the worker would come from a separate origin with a strict Content-Security-
// Policy (`default-src 'none'`), so the browser itself refuses any request even if a global were
// missed; a dev server on one origin cannot give it that, which is why this prototype deletes
// globals and refuses `import` instead.

import { SANDBOX_BOOTSTRAP, type CallArgs, type ScriptFunction } from "./bootstrap";
import type { RawResult } from "./graph";
import { DEFAULT_SANDBOX_LIMITS, ScriptError, type SandboxLimits } from "./quickjs";

/** The worker's code: private references first, then the common bootstrap, then the messages. */
export const WORKER_SOURCE = /* js */ `
(function () {
  "use strict";
  var g = self;
  var post = g.postMessage.bind(g);
  var listen = g.addEventListener.bind(g);
  var indirectEval = g.eval;
  var stringify = JSON.stringify;
  var test = RegExp.prototype.test;
  // No code from strings: every function constructor throws, and eval goes with the bootstrap.
  function refuse() { throw new TypeError("code from strings is not allowed in a pack script"); }
  var protos = [
    Function.prototype,
    Object.getPrototypeOf(async function () {}),
    Object.getPrototypeOf(function* () {}),
    Object.getPrototypeOf(async function* () {}),
  ];
  refuse.prototype = Function.prototype;
  for (var i = 0; i < protos.length; i++)
    Object.defineProperty(protos[i], "constructor", { value: refuse, writable: false, configurable: false });
  Object.defineProperty(g, "Function", { value: refuse, writable: false, configurable: false });
  ${SANDBOX_BOOTSTRAP}
  var call = g.__renderlyCall;
  var loaded = false;
  listen("message", function (event) {
    var m = event.data;
    if (!m || typeof m !== "object") return;
    if (m.type === "load" && !loaded) {
      loaded = true;
      if (test.call(/\\bimport\\b/, m.source)) {
        post({ type: "loaded", ok: false, message: "a pack script cannot use the word import" });
        return;
      }
      try {
        indirectEval(m.source + "\\n//# sourceURL=" + m.file);
        post({ type: "loaded", ok: true, left: g.__renderlyLeft });
      } catch (e) {
        post({ type: "loaded", ok: false, message: String(e && e.message || e) });
      }
      return;
    }
    if (m.type === "call" && loaded) {
      try {
        var out = call(m.name, m.args);
        var buffers = out.slice(1);
        post({ type: "result", id: m.id, ok: true, json: out[0], buffers: buffers }, buffers);
      } catch (e) {
        var message;
        try { message = String(e && e.message || e); } catch (_) { message = "an error"; }
        post({ type: "result", id: m.id, ok: false, message: message });
      }
    }
  });
})();
`;

// This package has no DOM types (it runs in workers and in Node): the little of Worker it uses.
interface WorkerEvent {
  data: unknown;
  message?: string;
  preventDefault(): void;
}
interface WorkerLike {
  postMessage(message: unknown, transfer?: ArrayBuffer[]): void;
  terminate(): void;
  onmessage: ((event: WorkerEvent) => void) | null;
  onerror: ((event: WorkerEvent) => void) | null;
}
declare const Worker: new (url: string, options?: { name?: string }) => WorkerLike;

/** A sandbox whose answers come later (a worker). */
export interface AsyncScriptSandbox {
  readonly kind: "worker";
  call(name: ScriptFunction, args: CallArgs): Promise<RawResult>;
  dispose(): void;
}

type Reply =
  | { type: "loaded"; ok: boolean; message?: string; left?: string }
  | { type: "result"; id: number; ok: true; json: string; buffers: ArrayBuffer[] }
  | { type: "result"; id: number; ok: false; message: string };

export class WorkerSandbox implements AsyncScriptSandbox {
  readonly kind = "worker" as const;
  private nextId = 1;
  private readonly waiting = new Map<
    number,
    {
      resolve: (r: RawResult) => void;
      reject: (e: ScriptError) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  private dead: ScriptError | null = null;
  /** Messages that were not a reply the host was waiting for (a script cannot send any). */
  strays = 0;
  /** Globals the bootstrap could not delete. */
  left = "";

  private constructor(
    private readonly worker: WorkerLike,
    private readonly limits: SandboxLimits,
  ) {}

  /** Starts a worker and runs the script's top level within `setupMs`. */
  static async create(
    source: string,
    file: string,
    limits: SandboxLimits = DEFAULT_SANDBOX_LIMITS,
  ): Promise<WorkerSandbox> {
    const url = `data:text/javascript;charset=utf-8,${encodeURIComponent(WORKER_SOURCE)}`;
    const worker = new Worker(url, { name: "pack sandbox" });
    const sandbox = new WorkerSandbox(worker, limits);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        sandbox.kill(new ScriptError(`over its CPU budget (${limits.setupMs} ms)`, "cpu"));
        reject(sandbox.dead);
      }, limits.setupMs);
      worker.onerror = (event) => {
        event.preventDefault();
        clearTimeout(timer);
        sandbox.kill(
          new ScriptError(`the sandbox worker failed: ${event.message || "an error"}`, "crashed"),
        );
        reject(sandbox.dead);
      };
      worker.onmessage = (event) => {
        const m = event.data as Reply;
        if (m?.type !== "loaded") {
          sandbox.strays++;
          return;
        }
        clearTimeout(timer);
        if (!m.ok) {
          sandbox.kill(new ScriptError(m.message ?? "the script does not run", "error"));
          reject(sandbox.dead);
          return;
        }
        sandbox.left = typeof m.left === "string" ? m.left : "";
        worker.onmessage = (e) => sandbox.receive(e.data as Reply);
        worker.onerror = (e) => {
          e.preventDefault();
          sandbox.kill(
            new ScriptError(`the sandbox worker failed: ${e.message || "an error"}`, "crashed"),
          );
        };
        resolve();
      };
      worker.postMessage({ type: "load", source, file });
    });
    return sandbox;
  }

  private receive(m: Reply): void {
    const pending =
      m?.type === "result" && typeof m.id === "number" ? this.waiting.get(m.id) : undefined;
    if (!pending || m.type !== "result") {
      this.strays++;
      return;
    }
    this.waiting.delete(m.id);
    clearTimeout(pending.timer);
    if (!m.ok) pending.reject(new ScriptError(String(m.message), "error"));
    else if (typeof m.json !== "string" || !Array.isArray(m.buffers))
      pending.reject(new ScriptError("the sandbox sent a malformed result", "error"));
    else
      pending.resolve({ json: m.json, buffers: m.buffers.filter((b) => b instanceof ArrayBuffer) });
  }

  call(name: ScriptFunction, args: CallArgs): Promise<RawResult> {
    if (this.dead) return Promise.reject(this.dead);
    const id = this.nextId++;
    const ms = name === "setup" ? this.limits.setupMs : this.limits.callMs;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(
        () => this.kill(new ScriptError(`over its CPU budget (${ms} ms)`, "cpu")),
        ms,
      );
      this.waiting.set(id, { resolve, reject, timer });
      this.worker.postMessage({ type: "call", id, name, args: JSON.stringify(args) });
    });
  }

  /** Stops the worker; every call waiting fails with `error`. */
  private kill(error: ScriptError): void {
    if (this.dead) return;
    this.dead = error;
    this.worker.terminate();
    for (const { reject, timer } of this.waiting.values()) {
      clearTimeout(timer);
      reject(error);
    }
    this.waiting.clear();
  }

  dispose(): void {
    this.kill(new ScriptError("the sandbox is closed", "crashed"));
  }
}
