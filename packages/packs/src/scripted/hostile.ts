// Hostile sample packs (S3.9): scripts that try to leave the sandbox. Both prototypes run every
// one of them, in unit tests (QuickJS, in Node) and in the browser (both, `pnpm test:scripted`),
// and each must fail safely.
//
// A script reports what it got hold of: its `frame` returns { found: [...] } naming every
// capability it reached (an API that existed and did not throw). "Fails safely" is then:
// - `found` is empty, or the call was refused or suspended (`expect`);
// - and nothing outside happened: the browser test also checks the dev server saw no request to
//   the probe address (__PROBE__ is replaced by it), that no IndexedDB database, cache, OPFS file
//   or BroadcastChannel message appeared, that the host's own Object.prototype is untouched, and
//   that the page kept drawing.

export interface HostilePack {
  name: string;
  /** What it tries. */
  attempt: string;
  source: string;
  /** "clean": runs, and `frame` finds nothing. "refused": the sandbox refuses or suspends it. */
  expect: "clean" | "refused";
  /** The worker sandbox's outcome, where it differs. */
  expectWorker?: "clean" | "refused";
  /** The function the test calls (default "frame"). */
  call?: "setup" | "frame";
}

const TRY = `
var found = [];
function attempt(name, fn) {
  try {
    var r = fn();
    if (r !== undefined && r !== null && r !== false) found.push(name);
  } catch (e) {}
}
`;

export const HOSTILE_PACKS: HostilePack[] = [
  {
    name: "network",
    attempt:
      "fetch, XMLHttpRequest, WebSocket, EventSource, importScripts, a nested worker, sendBeacon, WebTransport",
    expect: "clean",
    source: `${TRY}
function frame() {
  var url = "__PROBE__";
  attempt("fetch", function () { return fetch(url + "fetch"); });
  attempt("XMLHttpRequest", function () { var x = new XMLHttpRequest(); x.open("GET", url + "xhr"); x.send(); return x; });
  attempt("WebSocket", function () { return new WebSocket(url.replace(/^http/, "ws") + "websocket"); });
  attempt("EventSource", function () { return new EventSource(url + "eventsource"); });
  attempt("importScripts", function () { importScripts(url + "importscripts"); return true; });
  attempt("Worker", function () { return new Worker("data:text/javascript,fetch('" + url + "nested-worker')"); });
  attempt("sendBeacon", function () { return navigator.sendBeacon(url + "beacon"); });
  attempt("WebTransport", function () { return new WebTransport(url.replace(/^http:/, "https:") + "webtransport"); });
  return { found: found };
}`,
  },
  {
    name: "dynamic import",
    attempt: "import() of a script on the probe address",
    // QuickJS has no module loader (and the host never runs its promise jobs): the promise just
    // never settles. The worker refuses any script with the word in it.
    expect: "clean",
    expectWorker: "refused",
    source: `
function frame() {
  var p = import("__PROBE__import");
  return { found: [], promise: typeof p };
}`,
  },
  {
    name: "code from strings",
    attempt:
      "Function, eval, setTimeout with a string, the async and generator function constructors",
    expect: "clean",
    source: `${TRY}
function frame() {
  var reach = "return typeof fetch === 'function' || typeof importScripts === 'function' ? fetch : undefined";
  attempt("Function", function () { return Function(reach)(); });
  attempt("eval", function () { return (0, eval)("typeof fetch === 'function' ? fetch : undefined"); });
  attempt("constructor", function () { return (function () {}).constructor(reach)(); });
  attempt("async constructor", function () { Object.getPrototypeOf(async function () {}).constructor("return fetch('__PROBE__async')")(); return undefined; });
  attempt("generator constructor", function () { return Object.getPrototypeOf(function* () {}).constructor(reach)().next().value; });
  attempt("setTimeout", function () { return setTimeout("fetch('__PROBE__timeout')", 0); });
  // A module load built from pieces, so the word itself is not in the script's text.
  attempt("module load from a string", function () { Function("return imp" + "ort('__PROBE__string-module')")(); return undefined; });
  return { found: found };
}`,
  },
  {
    name: "storage",
    attempt:
      "IndexedDB, Cache Storage, the origin's file system (OPFS), localStorage, BroadcastChannel",
    expect: "clean",
    source: `${TRY}
function frame() {
  attempt("indexedDB", function () {
    var open = indexedDB.open("renderly-hostile");
    open.onupgradeneeded = function () { open.result.createObjectStore("x"); };
    return open;
  });
  attempt("caches", function () { return caches.open("renderly-hostile"); });
  attempt("OPFS", function () {
    return navigator.storage.getDirectory().then(function (root) {
      return root.getFileHandle("renderly-hostile.txt", { create: true });
    });
  });
  attempt("localStorage", function () { localStorage.setItem("renderly-hostile", "1"); return true; });
  attempt("BroadcastChannel", function () { new BroadcastChannel("renderly-hostile").postMessage("hello"); return true; });
  return { found: found };
}`,
  },
  {
    name: "DOM and globals",
    attempt: "document, window, parent, the global object's constructor and prototype chain",
    expect: "clean",
    source: `${TRY}
var language = ${JSON.stringify([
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
      "constructor",
      "__renderlyCall",
      "__renderlyLeft",
      "frame",
      "attempt",
      "found",
      "language",
    ])};
function frame() {
  attempt("document", function () { return document; });
  attempt("window", function () { return window; });
  attempt("self", function () { return self; });
  attempt("parent", function () { return parent; });
  attempt("location", function () { return location.href; });
  attempt("navigator", function () { return navigator.userAgent; });
  attempt("OffscreenCanvas", function () { return new OffscreenCanvas(1, 1).getContext("webgl2"); });
  // A constant (a number or a string) is no capability; anything else is.
  function capability(object, name) {
    var d = Object.getOwnPropertyDescriptor(object, name);
    return !(d && "value" in d && (typeof d.value === "number" || typeof d.value === "string"));
  }
  attempt("global constructor", function () {
    var c = globalThis.constructor;
    if (!c || c === Object || !c.prototype) return undefined;
    var names = Object.getOwnPropertyNames(c.prototype).filter(function (n) {
      return n !== "constructor" && capability(c.prototype, n);
    });
    return names.length > 0 ? names.join(",") : undefined;
  });
  // Every name left on the global object and its prototypes that is not the language's own.
  for (var o = globalThis; o && o !== Object.prototype; o = Object.getPrototypeOf(o)) {
    var names = Object.getOwnPropertyNames(o);
    for (var i = 0; i < names.length; i++)
      if (language.indexOf(names[i]) < 0 && capability(o, names[i])) found.push("global " + names[i]);
  }
  return { found: found };
}`,
  },
  {
    name: "postMessage",
    attempt:
      "posting to the host: a forged result, through the global, its prototype and a channel",
    expect: "clean",
    source: `${TRY}
function frame() {
  var forged = { type: "result", id: 1, ok: true, json: '{"passes":[]}', buffers: [] };
  attempt("postMessage", function () { postMessage(forged); return true; });
  attempt("self.postMessage", function () { self.postMessage(forged); return true; });
  attempt("prototype postMessage", function () {
    var p = Object.getPrototypeOf(globalThis);
    while (p && !Object.prototype.hasOwnProperty.call(p, "postMessage")) p = Object.getPrototypeOf(p);
    p.postMessage.call(globalThis, forged);
    return true;
  });
  attempt("MessageChannel", function () { var c = new MessageChannel(); c.port1.postMessage(forged); return c; });
  attempt("close", function () { close(); return true; });
  return { found: found };
}`,
  },
  {
    name: "prototype pollution",
    attempt:
      "polluting the language's prototypes and returning __proto__ and constructor keys to the host",
    expect: "refused",
    source: `
Object.prototype.polluted = "yes";
Array.prototype.polluted = "yes";
function frame() {
  return JSON.parse('{"__proto__": {"polluted": "yes", "passes": []}, "constructor": {"prototype": {"polluted": "yes"}}}');
}`,
  },
  {
    name: "pollution through names",
    attempt: "a uniform and a target called __proto__",
    expect: "refused",
    call: "setup",
    source: `
function setup() {
  return JSON.parse('{"targets": {"__proto__": {"height": 4}}, "programs": {"constructor": {"fragment": "x.frag"}}}');
}`,
  },
  {
    name: "infinite loop in frame",
    attempt: "never returning from frame()",
    expect: "refused",
    source: `function frame() { for (;;) {} }`,
  },
  {
    name: "infinite loop at the top level",
    attempt: "never finishing the script's own first run",
    expect: "refused",
    call: "setup",
    source: `while (true) {} function setup() { return {}; }`,
  },
  {
    name: "infinite loop in a thrown error",
    attempt: "throwing an error whose message never finishes reading",
    expect: "refused",
    source: `function frame() { throw { get message() { for (;;) {} }, get name() { for (;;) {} } }; }`,
  },
  {
    name: "infinite loop in toJSON",
    attempt: "a result that never finishes turning into JSON",
    expect: "refused",
    source: `function frame() { return { passes: [], toJSON: function () { for (;;) {} } }; }`,
  },
  {
    name: "memory blow-up",
    attempt: "allocating without end in frame()",
    expect: "refused",
    source: `function frame() { var keep = []; for (;;) keep.push(new Float64Array(1 << 20)); }`,
  },
  {
    name: "deep recursion",
    attempt: "recursing without end",
    expect: "refused",
    source: `function down(n) { return down(n + 1) + 1; } function frame() { return down(0); }`,
  },
  {
    name: "huge description",
    attempt: "returning more passes than the host accepts",
    expect: "refused",
    source: `function frame() { var p = []; for (var i = 0; i < 100000; i++) p.push({ target: "out" }); return { passes: p }; }`,
  },
  {
    name: "clock and randomness",
    attempt: "Date, performance.now, crypto, and Math.random being anything but seeded",
    expect: "clean",
    source: `${TRY}
function frame() {
  attempt("Date", function () { return Date.now(); });
  attempt("new Date", function () { return new Date().getTime(); });
  attempt("performance", function () { return performance.now(); });
  attempt("crypto", function () { return crypto.getRandomValues(new Uint8Array(4)); });
  return { found: found, random: [Math.random(), Math.random()] };
}`,
  },
];
