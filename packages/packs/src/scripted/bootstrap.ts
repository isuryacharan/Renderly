// Code that runs inside a sandbox before a pack's script (both prototypes, S3.9). It is kept as
// text: QuickJS evaluates it in its own heap, the worker sandbox puts it in the worker's source.
//
// 1. Every global that is not part of the JavaScript language itself is deleted (an allow-list,
//    walking the global object's prototype chain too): no fetch, no XMLHttpRequest, no storage,
//    no timers, no workers, no clock. In QuickJS there is nothing to delete beyond `Date`; in a
//    worker this is the whole web platform.
// 2. `Date` is gone and `Math.random` is a seeded generator (mulberry32) the host reseeds before
//    every call, from the use's seed and the call: the same call always sees the same numbers.
// 3. `__renderlyCall(name, argsJson)` calls the script's `setup`, `frame` or `step` and returns
//    [json, ...buffers]: the result as JSON with every Float32Array, Uint16Array and Uint32Array
//    replaced by {"$buffer": i, "type": ...} and copied out as buffer i (graph.ts `decodeResult`).
//    The host captured the language functions it uses before the script runs; a script that
//    changes JSON or Array.prototype can only spoil its own result, which the host checks anyway.

/** ECMAScript globals a script keeps. Everything else on the global object is deleted. */
export const ALLOWED_GLOBALS = [
  "globalThis",
  "Object",
  "Function",
  "Array",
  "Number",
  "Boolean",
  "String",
  "Symbol",
  "BigInt",
  "Math",
  "JSON",
  "Reflect",
  "RegExp",
  "Proxy",
  "Map",
  "Set",
  "WeakMap",
  "WeakSet",
  "WeakRef",
  "FinalizationRegistry",
  "Promise",
  "Error",
  "EvalError",
  "RangeError",
  "ReferenceError",
  "SyntaxError",
  "TypeError",
  "URIError",
  "AggregateError",
  "ArrayBuffer",
  "DataView",
  "Int8Array",
  "Uint8Array",
  "Uint8ClampedArray",
  "Int16Array",
  "Uint16Array",
  "Int32Array",
  "Uint32Array",
  "Float32Array",
  "Float64Array",
  "BigInt64Array",
  "BigUint64Array",
  "parseFloat",
  "parseInt",
  "isFinite",
  "isNaN",
  "decodeURI",
  "decodeURIComponent",
  "encodeURI",
  "encodeURIComponent",
  "Infinity",
  "NaN",
  "undefined",
  "__renderlyCall",
] as const;

/**
 * The common part. Globals it could not delete are listed in `__renderlyLeft` (comma-separated),
 * so a test can assert there are none.
 */
export const SANDBOX_BOOTSTRAP = /* js */ `
(function () {
  "use strict";
  var g = globalThis;
  var allowed = ${JSON.stringify(ALLOWED_GLOBALS)};
  var keep = Object.create(null);
  for (var i = 0; i < allowed.length; i++) keep[allowed[i]] = true;
  var getOwnNames = Object.getOwnPropertyNames;
  var getProto = Object.getPrototypeOf;
  var describe = Object.getOwnPropertyDescriptor;
  var define = Object.defineProperty;
  var left = [];
  // The global object and every prototype above it, up to (not including) Object.prototype.
  for (var o = g; o && o !== Object.prototype; o = getProto(o)) {
    var names = getOwnNames(o);
    for (var j = 0; j < names.length; j++) {
      var name = names[j];
      if (keep[name] || name === "constructor") continue;
      var d = describe(o, name);
      if (d && d.configurable) delete o[name];
      else if (d && d.writable) o[name] = undefined;
      // A constant (a number or a string, such as a worker's TEMPORARY and PERSISTENT) is no
      // capability; anything else that stays is listed.
      else if (!(d && "value" in d && (typeof d.value === "number" || typeof d.value === "string"))) left.push(name);
    }
  }
  define(g, "__renderlyLeft", { value: left.join(","), writable: false, configurable: false });

  var stringify = JSON.stringify;
  var parse = JSON.parse;
  var isView = ArrayBuffer.isView;
  var bufferSlice = ArrayBuffer.prototype.slice;
  var imul = Math.imul;
  var F32 = Float32Array, U16 = Uint16Array, U32 = Uint32Array;
  var state = 0;
  function random() {
    state = (state + 0x6d2b79f5) | 0;
    var t = state;
    t = imul(t ^ (t >>> 15), t | 1);
    t ^= t + imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  define(Math, "random", { value: random, writable: false, configurable: false });

  function call(name, argsJson) {
    var args = parse(argsJson);
    state = args.seed | 0;
    var fn = g[name];
    if (typeof fn !== "function") throw new Error("the script has no " + name + "() function");
    var result = fn(args.ctx, args.a, args.b);
    var buffers = [];
    var json = stringify(result === undefined ? null : result, function (key, value) {
      if (!isView(value)) return value;
      var type = value instanceof F32 ? "Float32Array" : value instanceof U16 ? "Uint16Array" : value instanceof U32 ? "Uint32Array" : "other";
      buffers[buffers.length] = bufferSlice.call(value.buffer, value.byteOffset, value.byteOffset + value.byteLength);
      return { $buffer: buffers.length - 1, type: type };
    });
    var out = [json === undefined ? "null" : json];
    for (var k = 0; k < buffers.length; k++) out[out.length] = buffers[k];
    return out;
  }
  define(g, "__renderlyCall", { value: call, writable: false, configurable: false, enumerable: false });
})();
`;

/** The arguments of one call, as the bootstrap's `call` reads them. */
export interface CallArgs {
  /** Size and seed of this use: { width, height, aspect, seed, duration }. */
  ctx: Readonly<Record<string, number>>;
  /** frame: { progress, time, frame }; step: the step's index. */
  a?: unknown;
  /** The item's parameter values. */
  b?: unknown;
  /** Reseeds Math.random for this call. */
  seed: number;
}

/** The functions a script may define. */
export type ScriptFunction = "setup" | "frame" | "step";

/** A seed for one call: the use's seed mixed with the function and its argument (FNV-1a). */
export function callSeed(seed: number, name: ScriptFunction, index: number): number {
  let h = 0x811c9dc5 ^ (seed >>> 0);
  for (const c of `${name}:${index}`) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193);
  return h | 0;
}
