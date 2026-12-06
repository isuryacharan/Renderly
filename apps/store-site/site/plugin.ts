// The web store (S3.8, spec §8.1): a static site generated from a store's index, with a page per
// pack and an "Open in Renderly" link into the app. The same build publishes the store's files for
// the app (`index.json`, one archive per pack version, stills and previews), so one folder on a
// static host or CDN is both the web store and the store the app reads.
//
// Settings (environment variables, read when the dev server starts or the build runs):
//
// - STORE_INDEX_DIR: a published store (the registry's output, S3.7): `index.json`, the archives
//   and `previews/` as they are. When set, the site is generated from it and its files are copied.
// - STORE_PACKS: otherwise, pack folders to build the store from, separated by the platform's
//   path separator (";" on Windows, ":" elsewhere). A folder holding a `pack.json` is one pack;
//   any other folder is searched one level down. Default: the example packs in docs/packs/examples.
// - STORE_PREVIEWS: stills and previews as `<id>@<version>/<item>.webp|.webm`. Default: the app's
//   own preview folder (packs/previews/items), which has the example packs'.
// - RENDERLY_APP_URL: where the app is; "Open in Renderly" goes to `<app url>#/store/<pack id>`.
//   Hosting is not decided yet (open question 2): the default is a local dev server.
//
// The dev server serves every page and file with CORS (`Access-Control-Allow-Origin: *`) and
// nothing more, as GitHub Pages does, where the store is hosted. The app is cross-origin isolated
// (COEP) and reads the store from another origin, so it reads everything in CORS mode: fetches,
// and `crossorigin` on the pictures it shows from the store. A host must send that header.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { delimiter, join, relative } from "node:path";
import type { Connect, Plugin, ViteDevServer } from "vite";
import type { CatalogueSource, PackCatalogue } from "../../../packages/packs/src/catalogue";
import { publishCatalogue } from "../../../packages/packs/src/publish";
import { packCategories, storePacks, type StorePack } from "../../../packages/packs/src/store";
import { ICONS, type IconName } from "../../../packages/ui/src/icons";

const REPO = join(import.meta.dirname, "../../..");

export interface StoreFiles {
  index: PackCatalogue;
  /**
   * The index exactly as published: served byte for byte, because its signature
   * (`index.json.sig`, S3.7) covers these bytes, not the parsed index.
   */
  indexBytes: Uint8Array;
  /**
   * Every file the store publishes besides the index, by path: archives, stills, previews, and
   * the search index and signature when the registry made them.
   */
  files: Map<string, Uint8Array>;
}

function readFolder(root: string): Record<string, Uint8Array> {
  const out: Record<string, Uint8Array> = {};
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      if (name.startsWith(".")) continue;
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else out[relative(root, path).replace(/\\/g, "/")] = new Uint8Array(readFileSync(path));
    }
  };
  walk(root);
  return out;
}

const isDir = (path: string) => existsSync(path) && statSync(path).isDirectory();

function packFolders(paths: readonly string[]): string[] {
  const out: string[] = [];
  for (const path of paths) {
    if (!isDir(path)) continue;
    if (existsSync(join(path, "pack.json"))) out.push(path);
    else
      for (const name of readdirSync(path).sort())
        if (existsSync(join(path, name, "pack.json"))) out.push(join(path, name));
  }
  return out;
}

export interface SiteSettings {
  indexDir: string | null;
  packs: string[];
  previews: string;
  appUrl: string;
}

export function settings(env: NodeJS.ProcessEnv = process.env): SiteSettings {
  const appUrl = env["RENDERLY_APP_URL"] || "http://localhost:5180/";
  return {
    indexDir: env["STORE_INDEX_DIR"] || null,
    packs: env["STORE_PACKS"]
      ? env["STORE_PACKS"].split(delimiter).filter(Boolean)
      : [join(REPO, "docs/packs/examples")],
    previews: env["STORE_PREVIEWS"] || join(REPO, "packs/previews/items"),
    appUrl,
  };
}

/** The store's index and files, from a published store or built from pack folders. */
export async function storeFiles(s: SiteSettings): Promise<StoreFiles> {
  if (s.indexDir) {
    const all = readFolder(s.indexDir);
    const json = all["index.json"];
    if (!json) throw new Error(`${s.indexDir} has no index.json`);
    const { parseCatalogue } = await import("../../../packages/packs/src/catalogue");
    const index = parseCatalogue(JSON.parse(new TextDecoder().decode(json)));
    if (!index) throw new Error(`${s.indexDir}/index.json is not a pack index`);
    const files = new Map(Object.entries(all).filter(([path]) => path !== "index.json"));
    return { index, indexBytes: json, files };
  }
  const sources: CatalogueSource[] = packFolders(s.packs).map((dir) => ({
    files: readFolder(dir),
    builtin: false,
  }));
  const media = (pack: string, version: string, item: string) => {
    const out: { thumbnail?: string; preview?: string } = {};
    const base = `${pack}@${version}/${item}`;
    if (existsSync(join(s.previews, `${base}.webp`))) out.thumbnail = `previews/${base}.webp`;
    if (existsSync(join(s.previews, `${base}.webm`))) out.preview = `previews/${base}.webm`;
    return out;
  };
  // The same publish code as the registry's (S3.7): index, search index and archives.
  const build = await publishCatalogue({ sources, media, store: true });
  if (build.problems.length > 0)
    throw new Error(`A pack in the store does not validate:\n${build.problems.join("\n")}`);
  const indexBytes = build.files.get("index.json") as Uint8Array;
  const files = new Map([...build.files].filter(([path]) => path !== "index.json"));
  for (const item of build.index.items)
    for (const file of [item.thumbnail, item.preview])
      if (file)
        files.set(
          file,
          new Uint8Array(readFileSync(join(s.previews, file.slice("previews/".length)))),
        );
  return { index: build.index, indexBytes, files };
}

// --- pages ---

const esc = (text: string) =>
  text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function icon(name: IconName): string {
  const shapes = ICONS[name]
    .map(
      ([tag, attributes]) =>
        `<${tag} ${Object.entries(attributes)
          .map(([k, v]) => `${k}="${esc(v)}"`)
          .join(" ")}></${tag}>`,
    )
    .join("");
  return `<svg class="r-icon" viewBox="0 0 24 24" focusable="false" aria-hidden="true">${shapes}</svg>`;
}

const KIND_WORDS: Record<string, string> = {
  effect: "Effects",
  transition: "Transitions",
  filter: "LUTs",
};
const kinds = (pack: StorePack) => pack.kinds.map((k) => KIND_WORDS[k] ?? k).join(", ");

const size = (bytes: number) =>
  bytes < 1024 * 1024
    ? `${Math.max(1, Math.round(bytes / 1024))} KB`
    : `${(bytes / 1024 / 1024).toFixed(1)} MB`;

/** The app's address for a pack's page in its store. */
export const deepLink = (appUrl: string, id: string) =>
  `${appUrl.split("#")[0]}#/store/${encodeURIComponent(id)}`;

interface PageAssets {
  /** The tags that load the styles and the script, for a page `depth` folders down. */
  head(depth: number): string;
}

function page(title: string, depth: number, assets: PageAssets, body: string): string {
  const root = "../".repeat(depth) || "./";
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${esc(title)}</title>
    ${assets.head(depth)}
  </head>
  <body>
    <header class="site__top">
      <a class="site__brand text-body-strong" href="${root}">Renderly packs</a>
    </header>
    <main class="site__main">
${body}
    </main>
    <footer class="site__footer">Packs are made by their authors and offered under the licences shown on their pages.</footer>
  </body>
</html>
`;
}

function homePage(index: PackCatalogue, assets: PageAssets): string {
  const packs = storePacks(index).filter((p) => !p.latest.yanked);
  const cards = packs
    .map((pack) => {
      const still = pack.items.find((i) => i.thumbnail)?.thumbnail;
      const search = [
        pack.latest.name,
        pack.id,
        pack.latest.author?.name ?? "",
        ...packCategories(pack),
        ...pack.items.flatMap((i) => [i.name, ...(i.tags ?? [])]),
      ]
        .join(" ")
        .toLowerCase();
      return `      <li class="r-store__card" data-store-card data-pack="${esc(pack.id)}" data-search="${esc(search)}" data-kinds="${esc(pack.kinds.join(" "))}">
        <a class="r-store__open site__card-link" href="packs/${encodeURIComponent(pack.id)}/">
          <span class="r-store__cover">${still ? `<img src="${esc(still)}" alt="" loading="lazy" />` : icon("pack")}</span>
          <span class="r-store__name text-body-strong">${esc(pack.latest.name)}</span>
          <span class="r-store__meta text-small">${pack.latest.author ? `by ${esc(pack.latest.author.name)}` : esc(pack.id)}</span>
          <span class="r-store__meta text-small">${esc(kinds(pack))}</span>
        </a>
      </li>`;
    })
    .join("\n");
  return page(
    "Renderly packs",
    0,
    assets,
    `      <h1 class="text-display">Packs</h1>
      <p>Effects, transitions and LUTs for Renderly, made by the community. Open a pack in Renderly to install it.</p>
      <div class="r-store__bar" data-store-script hidden>
        <label class="r-field r-store__search">${icon("search")}<input type="search" data-store-search aria-label="Search packs" placeholder="Search packs" /></label>
        <label class="r-field"><select data-store-kind aria-label="Kind">
          <option value="">Everything</option><option value="effect">Effects</option><option value="transition">Transitions</option><option value="filter">LUTs</option>
        </select></label>
      </div>
      <ul class="r-store__grid" aria-label="Packs">
${cards}
      </ul>
      <p class="r-store__empty" data-store-none hidden>No packs match.</p>`,
  );
}

function packPage(pack: StorePack, appUrl: string, assets: PageAssets): string {
  const info = pack.latest;
  const up = "../../";
  const items = pack.items
    .map(
      (item) => `        <li class="r-store__item">
          ${
            item.preview
              ? `<video src="${esc(up + item.preview)}"${item.thumbnail ? ` poster="${esc(up + item.thumbnail)}"` : ""} muted loop playsinline controls preload="none" aria-label="Preview of ${esc(item.name)}"></video>`
              : `<span class="r-store__cover">${item.thumbnail ? `<img src="${esc(up + item.thumbnail)}" alt="" loading="lazy" />` : icon("effect")}</span>`
          }
          <span class="r-store__name text-small">${esc(item.name)}</span>
          <span class="r-store__meta text-small">${esc(KIND_WORDS[item.kind] ?? item.kind)}${item.description ? ` · ${esc(item.description)}` : ""}</span>
        </li>`,
    )
    .join("\n");
  const versions = pack.versions
    .map(
      (v) => `        <li class="r-store__row" data-version="${esc(v.version)}">
          <span class="text-timecode">${esc(v.version)}</span>
          ${v.published ? `<span class="r-store__meta text-small">${esc(v.published)}</span>` : ""}
          <span class="r-store__meta text-small">${size(v.size)}</span>
          ${v.yanked ? `<span class="r-badge r-badge--danger">${icon("warning")}Withdrawn${v.yankedReason ? `: ${esc(v.yankedReason)}` : ""}</span>` : ""}
        </li>`,
    )
    .join("\n");
  const fact = (term: string, value: string | undefined, mono = false) =>
    value
      ? `        <dt>${esc(term)}</dt><dd${mono ? ' class="text-timecode"' : ""}>${esc(value)}</dd>`
      : "";
  return page(
    `${info.name} · Renderly packs`,
    2,
    assets,
    `      <article class="r-store__page" data-pack="${esc(pack.id)}">
        <header class="r-store__head">
          <h1 class="text-heading">${esc(info.name)}</h1>
          ${info.author ? `<p class="r-store__meta">by ${info.author.url ? `<a class="site__link" href="${esc(info.author.url)}" rel="noopener">${esc(info.author.name)}</a>` : esc(info.author.name)}</p>` : ""}
          <a class="r-button r-button--primary site__open" data-open-in-app href="${esc(deepLink(appUrl, pack.id))}">${icon("download")}Open in Renderly</a>
        </header>
        ${info.description ? `<p class="r-store__description">${esc(info.description)}</p>` : ""}
        <dl class="r-store__facts">
${[
  fact("Licence", info.license),
  fact("Credit line", info.attribution),
  fact("Version", info.version, true),
  fact("Download", size(info.size), true),
  fact("Published", info.published, true),
  fact("Pack id", pack.id, true),
  fact("Kinds", kinds(pack)),
]
  .filter(Boolean)
  .join("\n")}
        </dl>
        <section class="site__items" aria-labelledby="items">
          <h2 id="items" class="r-store__heading text-title">In this pack</h2>
          <ul class="r-store__items">
${items}
          </ul>
        </section>
        <section aria-labelledby="versions">
          <h2 id="versions" class="r-store__heading text-title">Versions</h2>
          <ul class="r-store__rows">
${versions}
          </ul>
        </section>
      </article>`,
  );
}

/** Every page of the site, by path. */
export function sitePages(
  index: PackCatalogue,
  appUrl: string,
  assets: PageAssets,
): Map<string, string> {
  const pages = new Map<string, string>([["index.html", homePage(index, assets)]]);
  for (const pack of storePacks(index))
    pages.set(`packs/${encodeURIComponent(pack.id)}/index.html`, packPage(pack, appUrl, assets));
  return pages;
}

const TYPES: Record<string, string> = {
  json: "application/json",
  sig: "application/json",
  zip: "application/zip",
  webp: "image/webp",
  webm: "video/webm",
  html: "text/html; charset=utf-8",
};

export function storeSite(): Plugin {
  let server: ViteDevServer | null = null;
  const serve: Connect.NextHandleFunction = (req, res, next) => {
    const path = decodeURIComponent((req.url ?? "/").split("?")[0] ?? "/").replace(/^\/+/, "");
    const send = (body: Uint8Array | string, name: string) => {
      res.setHeader(
        "Content-Type",
        TYPES[name.split(".").pop() ?? ""] ?? "application/octet-stream",
      );
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Cache-Control", "no-cache");
      res.end(body);
    };
    if (path.startsWith("@") || path.startsWith("src/") || path.startsWith("node_modules/"))
      return next();
    void (async () => {
      const s = settings();
      const { index, indexBytes, files } = await storeFiles(s);
      if (path === "index.json") return send(indexBytes, path);
      const file = files.get(path);
      if (file) return send(file, path);
      const pages = sitePages(index, s.appUrl, {
        head: () => `<script type="module" src="/src/site.ts"></script>`,
      });
      const wanted = path === "" || path.endsWith("/") ? `${path}index.html` : path;
      const html = pages.get(wanted);
      if (html && server) return send(await server.transformIndexHtml(`/${wanted}`, html), wanted);
      next();
    })().catch((error: unknown) => {
      res.statusCode = 500;
      res.end(error instanceof Error ? error.message : String(error));
    });
  };
  return {
    name: "renderly-store-site",
    configureServer(dev) {
      server = dev;
      dev.middlewares.use(serve);
    },
    async generateBundle(_options, bundle) {
      const entry = Object.values(bundle).find((c) => c.type === "chunk" && c.isEntry);
      if (!entry || entry.type !== "chunk") throw new Error("The web store has no script");
      const css = [...(entry.viteMetadata?.importedCss ?? [])];
      const assets: PageAssets = {
        head: (depth) => {
          const root = "../".repeat(depth);
          return [
            ...css.map((file) => `<link rel="stylesheet" href="${root}${file}" />`),
            `<script type="module" src="${root}${entry.fileName}"></script>`,
          ].join("\n    ");
        },
      };
      const s = settings();
      const { index, indexBytes, files } = await storeFiles(s);
      this.emitFile({ type: "asset", fileName: "index.json", source: indexBytes });
      for (const [path, bytes] of files)
        this.emitFile({ type: "asset", fileName: path, source: bytes });
      for (const [path, html] of sitePages(index, s.appUrl, assets))
        this.emitFile({ type: "asset", fileName: path, source: html });
    },
  };
}
