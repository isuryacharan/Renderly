// Production hosting (R.6, docs/decisions/0029-hosting-headers.md): the headers the build writes,
// the store key check, and the WOFF2 decoder rewritten so it compiles no code from text.

import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import {
  contentSecurityPolicy,
  headersFile,
  headersFor,
  IMMUTABLE,
  NO_CACHE,
  originOf,
  parseHeadersFile,
  type HostingConfig,
} from "../pwa/headers";
import { withoutEval } from "../pwa/no-eval";
import { checkStoreKeys } from "../pwa/plugin";

const models = ["https://huggingface.co"];
const hosted: HostingConfig = {
  base: "/app/",
  storeUrl: "https://isuryacharan.github.io/renderly-packs/",
  diagnosticsUrl: "/.netlify/functions/diagnostics",
  modelSources: models,
};

const directive = (csp: string, name: string) =>
  csp
    .split("; ")
    .find((d) => d.startsWith(`${name} `))
    ?.split(" ")
    .slice(1) ?? [];

describe("content security policy", () => {
  it("allows no inline script, no eval and no plug-ins; WebAssembly only", () => {
    const csp = contentSecurityPolicy(hosted);
    expect(directive(csp, "script-src")).toEqual(["'self'", "'wasm-unsafe-eval'"]);
    expect(directive(csp, "worker-src")).toEqual(["'self'"]);
    expect(directive(csp, "style-src")).toEqual(["'self'"]);
    expect(directive(csp, "object-src")).toEqual(["'none'"]);
    expect(directive(csp, "base-uri")).toEqual(["'none'"]);
    expect(directive(csp, "frame-ancestors")).toEqual(["'none'"]);
    expect(csp).not.toMatch(/unsafe-inline|unsafe-eval'(?<!wasm-unsafe-eval')|\*(?!\.)/);
  });

  it("lists exactly the configured origins", () => {
    const csp = contentSecurityPolicy(hosted);
    const store = "https://isuryacharan.github.io";
    expect(directive(csp, "connect-src")).toEqual([
      "'self'",
      store,
      "https://fonts.googleapis.com",
      "https://fonts.gstatic.com",
      "https://huggingface.co",
      "https://*.huggingface.co",
      "https://*.hf.co",
    ]);
    expect(directive(csp, "img-src")).toEqual(["'self'", "data:", "blob:", store]);
    expect(directive(csp, "media-src")).toEqual(["'self'", "blob:", store]);
    expect(directive(csp, "font-src")).toEqual(["'self'", "https://fonts.gstatic.com"]);
  });

  it("a font mirror replaces Google Fonts; a diagnostics address elsewhere is added", () => {
    const csp = contentSecurityPolicy({
      base: "/",
      fontMirror: "https://fonts.example.org/renderly/",
      diagnosticsUrl: "https://reports.example.org/in",
      modelSources: models,
      extraConnect: ["https://models.example.org/whisper/"],
    });
    expect(csp).not.toContain("googleapis");
    expect(directive(csp, "font-src")).toEqual(["'self'", "https://fonts.example.org"]);
    expect(directive(csp, "connect-src")).toEqual(
      expect.arrayContaining([
        "https://fonts.example.org",
        "https://reports.example.org",
        "https://models.example.org",
      ]),
    );
  });

  it("a build with nothing configured reaches only fonts and models", () => {
    const csp = contentSecurityPolicy({ base: "/", modelSources: models });
    expect(directive(csp, "img-src")).toEqual(["'self'", "data:", "blob:"]);
    expect(directive(csp, "connect-src")).toHaveLength(6);
  });

  it("origins: relative and non-http addresses add nothing", () => {
    expect(originOf("/x")).toBeNull();
    expect(originOf("javascript:alert(1)")).toBeNull();
    expect(originOf("data:text/plain,x")).toBeNull();
    expect(originOf("https://a.example/b?c")).toBe("https://a.example");
  });
});

describe("_headers", () => {
  const rules = parseHeadersFile(headersFile(hosted));
  const sent = (path: string) => headersFor(rules, path);

  it("every path is cross-origin isolated and under the policy", () => {
    for (const path of ["/app/", "/app/index.html", "/app/sw.js", "/app/assets/index-abc.js"]) {
      const h = sent(path);
      expect(h.get("cross-origin-opener-policy")).toBe("same-origin");
      expect(h.get("cross-origin-embedder-policy")).toBe("require-corp");
      expect(h.get("content-security-policy")).toBe(contentSecurityPolicy(hosted));
      expect(h.get("x-content-type-options")).toBe("nosniff");
    }
  });

  it("caching: hashed files for a year, the page, sw.js and packs revalidated, one value each", () => {
    expect(sent("/app/assets/render-worker-D4EzPgQl.js").get("cache-control")).toBe(IMMUTABLE);
    for (const path of [
      "/app/",
      "/app/index.html",
      "/app/sw.js",
      "/app/manifest.webmanifest",
      "/app/packs/index.json",
    ])
      expect(sent(path).get("cache-control")).toBe(NO_CACHE);
    // Rules that overlap would be joined into a contradiction ("no-cache, public, ...").
    for (const [path, value] of [
      ["/app/assets/x.js", IMMUTABLE],
      ["/app/sw.js", NO_CACHE],
      ["/app/packs/a/b.zip", NO_CACHE],
    ] as const)
      expect(sent(path).get("cache-control")).toBe(value);
  });

  it("nothing outside the base is covered", () => {
    expect(sent("/").size).toBe(0);
    expect(sent("/landing.html").size).toBe(0);
  });

  it("reads back what it writes", () => {
    const text = headersFile(hosted);
    expect(text.split("\n")[0]).toMatch(/^# Written by the build/);
    expect(rules[0]?.path).toBe("/app/*");
    expect(() => parseHeadersFile("/x\n  no colon here")).toThrow(/not a header line/);
  });
});

describe("store keys", () => {
  it("a build that names a store must name its public key", () => {
    expect(checkStoreKeys({})).toBeNull();
    expect(checkStoreKeys({ VITE_RENDERLY_STORE_URL: "https://s.example/" })).toMatch(
      /VITE_RENDERLY_STORE_KEYS is not/,
    );
    expect(
      checkStoreKeys({
        VITE_RENDERLY_STORE_URL: "https://s.example/",
        VITE_RENDERLY_STORE_KEYS: " ",
      }),
    ).not.toBeNull();
    expect(
      checkStoreKeys({
        VITE_RENDERLY_STORE_URL: "https://s.example/",
        VITE_RENDERLY_STORE_KEYS: "k",
      }),
    ).toBeNull();
    expect(
      checkStoreKeys({
        VITE_RENDERLY_STORE_URL: "http://localhost:5451/",
        RENDERLY_ALLOW_UNSIGNED_STORE: "1",
      }),
    ).toBeNull();
  });
});

describe("the WOFF2 decoder without code from text", () => {
  const fonts = createRequire(new URL("../../../packages/fonts/package.json", import.meta.url));
  const decoderPath = join(fonts.resolve("woff2-encoder"), "..", "decompress.js");
  const original = readFileSync(decoderPath, "utf8");
  const woff2 = new Uint8Array(
    readFileSync(
      createRequire(new URL("../package.json", import.meta.url)).resolve(
        "@fontsource-variable/geist/files/geist-latin-wght-normal.woff2",
      ),
    ),
  );

  it("replaces the one `new Function` and nothing else", () => {
    const patched = withoutEval(original);
    expect(original).toContain("(Function,m).apply(null,h)");
    expect(patched).not.toContain("(Function,");
    expect(patched).not.toMatch(/new Function|\bFunction\(/);
    expect(patched.length).toBeLessThan(original.length);
  });

  it("decodes a font to the same bytes, with the Function constructor taken away", async () => {
    const dir = mkdtempSync(join(tmpdir(), "renderly-woff2-"));
    const copy = join(dir, "patched.mjs");
    writeFileSync(copy, withoutEval(original));
    const expected = await (
      (await import(/* @vite-ignore */ pathToFileURL(decoderPath).href)) as {
        default: (b: Uint8Array) => Promise<Uint8Array>;
      }
    ).default(woff2);
    const FunctionBefore = globalThis.Function;
    const refused = new Proxy(FunctionBefore, {
      construct: () => {
        throw new EvalError("code generation from strings disallowed");
      },
      apply: () => {
        throw new EvalError("code generation from strings disallowed");
      },
    });
    globalThis.Function = refused;
    try {
      const patched = (await import(/* @vite-ignore */ pathToFileURL(copy).href)) as {
        default: (b: Uint8Array) => Promise<Uint8Array>;
      };
      const got = await patched.default(woff2);
      expect(got.length).toBeGreaterThan(woff2.length);
      expect(Buffer.from(got).equals(Buffer.from(expected))).toBe(true);
    } finally {
      globalThis.Function = FunctionBefore;
    }
  });

  it("refuses a decoder it does not know", () => {
    expect(() => withoutEval(original.replace("h=[P,g,B,AQ,I[0],I[1]]", "h=[]"))).toThrow(
      /not the version the build expects/,
    );
    expect(() => withoutEval("export default 1")).toThrow(/not the version/);
  });
});
