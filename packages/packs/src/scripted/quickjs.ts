// Sandbox prototype 1 (S3.9): a JavaScript interpreter compiled to WebAssembly (QuickJS, through
// quickjs-emscripten, MIT), run synchronously inside the worker that renders.
//
// - The script lives in the interpreter's own heap, inside the WASM module's linear memory. The
//   host exposes no function to it: it gets plain data in (JSON text) and gives JSON text and
//   buffers back. So it has no DOM, no network, no storage, no clock (Date is not even built) and
//   no way to reach a host object: there is nothing to reach.
// - Each item has a runtime of its own (its own heap and limits): an item cannot see another's.
// - CPU: an interrupt handler QuickJS calls while it runs stops a call past its deadline. Memory:
//   QuickJS's allocator refuses past the runtime's limit; the stack is limited too. A call that
//   runs out of either throws inside the interpreter and the host gets an error, never a hang.
// - Calls are synchronous: `frame` is answered in the middle of compositing a frame.
// - The interpreter (about 0.6 MB of JavaScript with the WASM inside) is loaded only when the
//   first scripted item is given to a worker: no bundle carries it otherwise.

import type {
  Intrinsics,
  QuickJSContext,
  QuickJSHandle,
  QuickJSRuntime,
  QuickJSWASMModule,
} from "quickjs-emscripten-core";
import { SANDBOX_BOOTSTRAP, type CallArgs, type ScriptFunction } from "./bootstrap";
import type { RawResult } from "./graph";

/** Why a sandbox stopped a call. */
export type ScriptFailure = "error" | "cpu" | "memory" | "crashed";

export class ScriptError extends Error {
  constructor(
    message: string,
    readonly reason: ScriptFailure,
  ) {
    super(message);
  }
}

export interface SandboxLimits {
  /** Wall-clock time the script's top level and `setup` may take, ms. */
  setupMs: number;
  /** Time one `frame` or `step` call may take, ms. */
  callMs: number;
  /** Heap of the script (QuickJS: enforced by its allocator; worker: not enforceable). */
  memoryBytes: number;
  /** Stack of the script (QuickJS only). */
  stackBytes: number;
}

export const DEFAULT_SANDBOX_LIMITS: SandboxLimits = {
  setupMs: 2000,
  callMs: 50,
  memoryBytes: 64 * 1024 * 1024,
  // Below the host engine's own stack limit, so QuickJS refuses deep recursion before the
  // browser does (which would stop the interpreter mid-call).
  stackBytes: 128 * 1024,
};

/** A sandbox that answers at once (QuickJS). */
export interface ScriptSandbox {
  readonly kind: "quickjs";
  call(name: ScriptFunction, args: CallArgs): RawResult;
  /** Memory the script's heap uses now, bytes. */
  memory(): number;
  dispose(): void;
}

/** Time to read a thrown error (which may run the script's getters), ms. */
const ERROR_READ_MS = 20;

let loading: Promise<QuickJSWASMModule> | null = null;

/** Loads (once per worker) and returns the QuickJS module. About 15 ms. */
export function loadQuickJs(): Promise<QuickJSWASMModule> {
  loading ??= Promise.all([
    import("quickjs-emscripten-core"),
    import("@jitl/quickjs-singlefile-browser-release-sync"),
  ]).then(([core, variant]) => core.newQuickJSWASMModuleFromVariant(variant.default));
  return loading;
}

/** The language a script gets: QuickJS's defaults without Date (no clock). */
const INTRINSICS: Intrinsics = {
  BaseObjects: true,
  Date: false,
  Eval: true,
  StringNormalize: true,
  RegExp: true,
  JSON: true,
  Proxy: true,
  MapSet: true,
  TypedArrays: true,
  Promise: true,
};

const now = () => globalThis.performance.now();

export class QuickJsSandbox implements ScriptSandbox {
  readonly kind = "quickjs" as const;
  private readonly runtime: QuickJSRuntime;
  private readonly vm: QuickJSContext;
  private readonly entry: QuickJSHandle;
  private deadline = Infinity;
  private disposed = false;

  /**
   * Starts a sandbox and runs the script's top level (within `setupMs`). Throws a ScriptError
   * when the script does not run.
   */
  constructor(
    module: QuickJSWASMModule,
    source: string,
    file: string,
    private readonly limits: SandboxLimits = DEFAULT_SANDBOX_LIMITS,
  ) {
    this.runtime = module.newRuntime();
    this.runtime.setMemoryLimit(limits.memoryBytes);
    this.runtime.setMaxStackSize(limits.stackBytes);
    this.runtime.setInterruptHandler(() => now() > this.deadline);
    this.vm = this.runtime.newContext({ intrinsics: INTRINSICS });
    try {
      this.run(limits.setupMs, () => this.vm.evalCode(SANDBOX_BOOTSTRAP, "bootstrap.js"));
      this.run(limits.setupMs, () => this.vm.evalCode(source, file));
      this.entry = this.vm.getProp(this.vm.global, "__renderlyCall");
    } catch (error) {
      this.vm.dispose();
      this.runtime.dispose();
      this.disposed = true;
      throw error;
    }
  }

  /** Runs `body` with a deadline; turns a failure inside the interpreter into a ScriptError. */
  private run(ms: number, body: () => ReturnType<QuickJSContext["evalCode"]>): QuickJSHandle {
    const started = now();
    this.deadline = started + ms;
    let result: ReturnType<QuickJSContext["evalCode"]>;
    try {
      result = body();
    } catch (error) {
      // The interpreter itself failed (out of WASM memory): nothing in it can be trusted again.
      throw new ScriptError(`the interpreter stopped: ${String(error)}`, "crashed");
    } finally {
      this.deadline = Infinity;
    }
    if (result.error) {
      // Reading the error runs script code too (a getter on `message`): it gets a deadline of its
      // own, and an error that cannot be read is just "an error".
      let dumped: { name?: string; message?: string } | string;
      this.deadline = now() + ERROR_READ_MS;
      try {
        dumped = this.vm.dump(result.error) as { name?: string; message?: string } | string;
      } catch {
        dumped = "an error that cannot be read";
      } finally {
        this.deadline = Infinity;
        result.error.dispose();
      }
      const name = typeof dumped === "object" && dumped ? String(dumped.name ?? "") : "";
      const message =
        typeof dumped === "object" && dumped
          ? `${name || "Error"}: ${String(dumped.message ?? "")}`.slice(0, 500)
          : String(dumped).slice(0, 500);
      if (/interrupted/i.test(message) && now() - started >= ms)
        throw new ScriptError(`over its CPU budget (${ms} ms)`, "cpu");
      if (name === "InternalError" && /out of memory|stack overflow/i.test(message))
        throw new ScriptError(
          /stack/i.test(message)
            ? "over its stack budget"
            : `over its memory budget (${Math.round(this.limits.memoryBytes / 1048576)} MB)`,
          "memory",
        );
      throw new ScriptError(message, "error");
    }
    return result.value;
  }

  call(name: ScriptFunction, args: CallArgs): RawResult {
    if (this.disposed) throw new ScriptError("the sandbox is closed", "crashed");
    const vm = this.vm;
    const ms = name === "setup" ? this.limits.setupMs : this.limits.callMs;
    const nameHandle = vm.newString(name);
    const argsHandle = vm.newString(JSON.stringify(args));
    let out: QuickJSHandle;
    try {
      out = this.run(ms, () => vm.callFunction(this.entry, vm.undefined, nameHandle, argsHandle));
    } finally {
      nameHandle.dispose();
      argsHandle.dispose();
    }
    try {
      const length = vm.getNumber(vm.getProp(out, "length"));
      const first = vm.getProp(out, 0);
      const json = vm.getString(first);
      first.dispose();
      const buffers: ArrayBuffer[] = [];
      for (let i = 1; i < length; i++) {
        const handle = vm.getProp(out, i);
        try {
          const view = vm.getArrayBuffer(handle);
          // A copy: the view points into WASM memory, which moves when it grows.
          buffers.push(view.value.slice().buffer);
          view.dispose();
        } finally {
          handle.dispose();
        }
      }
      return { json, buffers };
    } finally {
      out.dispose();
    }
  }

  memory(): number {
    if (this.disposed) return 0;
    const usage = this.runtime.dumpMemoryUsage();
    const m = /memory used\s+\d+\s+(\d+)/i.exec(usage);
    return m ? Number(m[1]) : 0;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.entry.dispose();
    this.vm.dispose();
    this.runtime.dispose();
  }
}
