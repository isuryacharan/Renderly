// Production hosting headers (R.6, docs/decisions/0029-hosting-headers.md): the content security
// policy, cross-origin isolation and caching rules a host must send for the editor, written by the
// build into `_headers` (the format Netlify and Cloudflare Pages read; other hosts copy the rules,
// docs/release/hosting.md). Pure: no file system, no network, so it is unit-tested.
//
// The policy allows exactly the origins this build was configured to reach: the app itself, the
// pack store, the font catalogue (Google Fonts) or a font mirror, the speech-model host, and the
// diagnostics address. Nothing else may run, load or be fetched. A build that is given a store,
// a mirror or a diagnostics address gets that origin, and no other, in the policy.

/** What a build was told about the outside world. */
export interface HostingConfig {
  /** The base path the editor is served at ("/" or "/app/"), as Vite's `base`. */
  base: string;
  /** `VITE_RENDERLY_STORE_URL`. */
  storeUrl?: string | undefined;
  /** `VITE_RENDERLY_FONT_MIRROR`; without one, fonts come from Google Fonts. */
  fontMirror?: string | undefined;
  /** `VITE_RENDERLY_DIAGNOSTICS_URL`. */
  diagnosticsUrl?: string | undefined;
  /** Where speech models are downloaded from (packages/ai/models.json `source`). */
  modelSources: readonly string[];
  /** More origins the app may fetch from (`RENDERLY_CSP_CONNECT`, space-separated): a model mirror. */
  extraConnect?: readonly string[];
}

/** Google Fonts: the stylesheets and the font files they name (packages/fonts sources.ts). */
export const GOOGLE_FONTS = ["https://fonts.googleapis.com", "https://fonts.gstatic.com"];
const GOOGLE_FONT_FILES = "https://fonts.gstatic.com";

/**
 * Hugging Face answers a model file with a redirect to its content network (`us.aws.cdn.hf.co`
 * and others under hf.co, measured 2026-12-10); the policy is checked again on every redirect,
 * so those hosts must be allowed too.
 */
const MODEL_REDIRECTS: Record<string, readonly string[]> = {
  "https://huggingface.co": ["https://*.huggingface.co", "https://*.hf.co"],
};

/** An address's origin, or null when it is not an http(s) address. Relative ones are 'self'. */
export function originOf(address: string | undefined): string | null {
  if (!address) return null;
  try {
    const url = new URL(address, "https://renderly.invalid/");
    if (url.origin === "https://renderly.invalid") return null; // same origin as the app
    return url.protocol === "https:" || url.protocol === "http:" ? url.origin : null;
  } catch {
    return null;
  }
}

const unique = (list: readonly (string | null)[]) => [
  ...new Set(list.filter((x): x is string => !!x)),
];

/** The policy's directives, in order. */
export function cspDirectives(config: HostingConfig): [string, string[]][] {
  const store = originOf(config.storeUrl);
  const mirror = originOf(config.fontMirror);
  const diagnostics = originOf(config.diagnosticsUrl);
  const models = config.modelSources.map(originOf);
  const modelRedirects = models.flatMap((m) => (m ? (MODEL_REDIRECTS[m] ?? []) : []));
  const fontOrigins = mirror ? [mirror] : GOOGLE_FONTS;
  const fontFiles = mirror ? [mirror] : [GOOGLE_FONT_FILES];
  return [
    ["default-src", ["'self'"]],
    // WebAssembly (HarfBuzz, the font decoder, QuickJS, ONNX Runtime) is compiled from bytes:
    // 'wasm-unsafe-eval' allows that and nothing else. No inline script, no eval.
    ["script-src", ["'self'", "'wasm-unsafe-eval'"]],
    // Every worker and the audio worklet is a file of the build.
    ["worker-src", ["'self'"]],
    ["style-src", ["'self'"]],
    ["font-src", unique(["'self'", ...fontFiles])],
    // Thumbnails and covers are drawn into blob: and data: pictures; store stills come from the store.
    ["img-src", unique(["'self'", "data:", "blob:", store])],
    // Store previews are videos; source previews may play object URLs.
    ["media-src", unique(["'self'", "blob:", store])],
    [
      "connect-src",
      unique([
        "'self'",
        store,
        ...fontOrigins,
        ...models,
        ...modelRedirects,
        diagnostics,
        ...(config.extraConnect ?? []).map(originOf),
      ]),
    ],
    ["manifest-src", ["'self'"]],
    ["object-src", ["'none'"]],
    ["frame-src", ["'none'"]],
    ["frame-ancestors", ["'none'"]],
    ["base-uri", ["'none'"]],
    ["form-action", ["'none'"]],
  ];
}

export function contentSecurityPolicy(config: HostingConfig): string {
  return cspDirectives(config)
    .map(([name, values]) => `${name} ${values.join(" ")}`)
    .join("; ");
}

/** Headers every response of the editor gets. */
export function securityHeaders(config: HostingConfig): [string, string][] {
  return [
    // SharedArrayBuffer (the audio clock) needs the page and its workers cross-origin isolated.
    ["Cross-Origin-Opener-Policy", "same-origin"],
    ["Cross-Origin-Embedder-Policy", "require-corp"],
    ["Cross-Origin-Resource-Policy", "same-origin"],
    ["Content-Security-Policy", contentSecurityPolicy(config)],
    ["X-Content-Type-Options", "nosniff"],
    ["Referrer-Policy", "strict-origin-when-cross-origin"],
    // Fullscreen (the viewer), the clipboard (credits, problem reports) and, for voice-over
    // (S8.4), the microphone are used, the last by the app itself only; nothing else.
    [
      "Permissions-Policy",
      "camera=(), microphone=(self), geolocation=(), payment=(), usb=(), serial=(), hid=(), bluetooth=()",
    ],
  ];
}

/** Revalidated on every load: the page, the service worker and the files that name the build. */
export const NO_CACHE = "no-cache";
/** Hashed build files never change under their name. */
export const IMMUTABLE = "public, max-age=31536000, immutable";

/**
 * Caching rules by path under the base. Paths do not overlap, because a host that reads `_headers`
 * joins the values of every rule that matches (two Cache-Control values would contradict).
 * Pack archives and previews are revalidated: their names carry a version, not a content hash.
 */
export function cacheRules(base: string): [string, string][] {
  const b = base.endsWith("/") ? base : `${base}/`;
  return [
    [b, NO_CACHE],
    [`${b}index.html`, NO_CACHE],
    [`${b}sw.js`, NO_CACHE],
    [`${b}manifest.webmanifest`, NO_CACHE],
    [`${b}icon.svg`, NO_CACHE],
    [`${b}packs/*`, NO_CACHE],
    [`${b}assets/*`, IMMUTABLE],
  ];
}

/** The `_headers` file. */
export function headersFile(config: HostingConfig): string {
  const b = config.base.endsWith("/") ? config.base : `${config.base}/`;
  const lines = [
    "# Written by the build (apps/editor/pwa/headers.ts); do not edit. See docs/release/hosting.md.",
    "# Netlify and Cloudflare Pages read this file; other hosts must send the same headers.",
    `${b}*`,
    ...securityHeaders(config).map(([name, value]) => `  ${name}: ${value}`),
  ];
  for (const [path, value] of cacheRules(b)) lines.push(path, `  Cache-Control: ${value}`);
  return `${lines.join("\n")}\n`;
}

/** Reads the rules of a `_headers` file: path patterns and their headers, in order. */
export function parseHeadersFile(text: string): { path: string; headers: [string, string][] }[] {
  const rules: { path: string; headers: [string, string][] }[] = [];
  for (const raw of text.split(/\r?\n/)) {
    if (!raw.trim() || raw.trimStart().startsWith("#")) continue;
    if (!/^\s/.test(raw)) {
      rules.push({ path: raw.trim(), headers: [] });
      continue;
    }
    const at = raw.indexOf(":");
    const rule = rules[rules.length - 1];
    if (at < 0 || !rule) throw new Error(`not a header line: ${raw}`);
    rule.headers.push([raw.slice(0, at).trim(), raw.slice(at + 1).trim()]);
  }
  return rules;
}

/**
 * The headers a `_headers` host sends for `pathname`: every matching rule's, values of the same
 * header joined with ", " (as Netlify does). A `*` matches any rest of the path.
 */
export function headersFor(
  rules: ReturnType<typeof parseHeadersFile>,
  pathname: string,
): Map<string, string> {
  const out = new Map<string, string>();
  for (const rule of rules) {
    const pattern = new RegExp(
      `^${rule.path.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`,
    );
    if (!pattern.test(pathname)) continue;
    for (const [name, value] of rule.headers) {
      const key = name.toLowerCase();
      out.set(key, out.has(key) ? `${out.get(key)}, ${value}` : value);
    }
  }
  return out;
}
