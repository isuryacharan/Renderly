// The WOFF2 decoder (woff2-encoder, MIT) is WebAssembly with Emscripten's embind glue, built with
// dynamic code: each exported function's wrapper is written as text and compiled with
// `new Function`. The app's content security policy allows no string evaluation (docs/decisions/
// 0029-hosting-headers.md), so under it every decode would throw and no Google font or built-in
// face could be read. This build step replaces that one place with the same wrapper written as a
// closure (what Emscripten emits when built without dynamic execution). It matches the package's
// exact text and fails the build when the text changes, so an upgrade is looked at, not missed.

import type { Plugin } from "vite";

/** The module this applies to. */
export const WOFF2_DECOMPRESS = /woff2-encoder[\\/]dist[\\/]decompress\.js$/;

// The generated wrapper, from its first line to the `new Function` call that compiles it.
const START = "var d=`\n        return function ${AB(A)}(${c}) {";
const END = "(Function,m).apply(null,h)";
// Guards: the names the replacement relies on. In the crafting function `A` is the name, `I` the
// argument types, `g` the invoker, `B` the function pointer, `G` the type count, `l` whether a
// destructor list is needed, `b` whether there is a return value, `P` throws a binding error and
// `AQ` runs destructors. `Z` (a class method) is always false for free functions.
const GUARDS = [
  "for(var Z=null!==I[1]&&!1,l=!1,Y=1;Y<I.length;++Y)if(null!==I[Y]&&void 0===I[Y].destructorFunction){l=!0;break}",
  'for(var b="void"!==I[0].name,',
  "h=[P,g,B,AQ,I[0],I[1]]",
];

const CLOSURE = `return function(...args){
  if(args.length!==G-2)P("function "+A+" called with "+args.length+" arguments, expected "+(G-2));
  var destructors=l?[]:null,wired=[];
  for(var Y=0;Y<G-2;++Y)wired.push(I[Y+2].toWireType(destructors,args[Y]));
  var rv=g(B,...wired);
  if(l)AQ(destructors);else for(var Y=2;Y<I.length;++Y)if(I[Y].destructorFunction!==null)I[Y].destructorFunction(wired[Y-2]);
  if(b)return I[0].fromWireType(rv);
}`;

/** The decoder's code with its one `new Function` replaced by a closure; throws if it does not match. */
export function withoutEval(code: string): string {
  const start = code.indexOf(START);
  const end = code.indexOf(END, start);
  const missing = GUARDS.filter((guard) => !code.includes(guard));
  if (start < 0 || end < 0 || missing.length > 0 || code.indexOf(START, start + 1) >= 0)
    throw new Error(
      "woff2-encoder's decoder is not the version the build expects (apps/editor/pwa/no-eval.ts): " +
        "check that it still compiles code at run time and update the replacement",
    );
  return code.slice(0, start) + CLOSURE + code.slice(end + END.length);
}

/** Applies `withoutEval` to the WOFF2 decoder, in the page and in workers. */
export function noEval(): Plugin {
  return {
    name: "renderly-no-eval",
    enforce: "pre",
    transform(code, id) {
      if (!WOFF2_DECOMPRESS.test(id.split("?")[0] ?? id)) return null;
      return { code: withoutEval(code), map: null };
    },
  };
}
