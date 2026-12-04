// Dev only: serves the Noto fonts fetched into .cache/fonts (scripts/fetch-fonts.mjs) to the
// text engine page (text.html), as GET /__text-fonts/<file>.

import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { Plugin } from "vite";

export function textFonts(dir: string): Plugin {
  return {
    name: "renderly-text-fonts",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use("/__text-fonts", (req, res) => {
        const name = basename(decodeURIComponent((req.url ?? "/").split("?")[0] ?? "/"));
        const file = join(dir, name);
        if (!/\.(ttf|otf)$/i.test(name) || !existsSync(file)) {
          res.statusCode = 404;
          res.end();
          return;
        }
        res.setHeader("Content-Type", "font/ttf");
        res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
        res.end(readFileSync(file));
      });
    },
  };
}
