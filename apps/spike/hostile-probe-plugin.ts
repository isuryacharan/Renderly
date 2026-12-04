// Dev only (S3.9): the address hostile sample packs try to reach. Any request that arrives here
// is a sandbox escape; `pnpm test:scripted` asserts there are none.
//
//   ANY /__hostile/<anything>   recorded, answered 204 (with CORS and CORP, so nothing is refused
//                               on the browser's side: only the sandbox may stop a request)
//   GET /__hostile-log          JSON list of the paths recorded; ?clear empties it

import type { Plugin } from "vite";

export function hostileProbe(): Plugin {
  const seen: string[] = [];
  return {
    name: "renderly-hostile-probe",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const url = req.url ?? "";
        if (url.startsWith("/__hostile-log")) {
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify(seen));
          if (url.includes("clear")) seen.length = 0;
          return;
        }
        if (!url.startsWith("/__hostile/")) {
          next();
          return;
        }
        seen.push(`${req.method ?? "GET"} ${url}`);
        res.setHeader("Access-Control-Allow-Origin", "*");
        res.setHeader("Cross-Origin-Resource-Policy", "cross-origin");
        res.setHeader("Content-Type", "text/javascript");
        res.statusCode = 200;
        res.end("// nothing");
      });
    },
  };
}
