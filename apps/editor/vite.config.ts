import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { defineConfig } from "vite";
import { packCatalogue } from "./packs/plugin";
import { noEval } from "./pwa/no-eval";
import { pwa } from "./pwa/plugin";

/**
 * The version a build reports (diagnostics, "Report a problem"; docs/decisions/0030): the
 * `VITE_RENDERLY_VERSION` it is given (a release build gets exactly its version), else the root
 * package.json version with the commit after a "+" ("0.9.0+20c2cd9"), as SemVer build metadata.
 */
function buildVersion(): string {
  const given = process.env["VITE_RENDERLY_VERSION"];
  if (given) return given;
  const { version } = JSON.parse(
    readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
  ) as { version: string };
  try {
    const commit = execSync("git rev-parse --short HEAD", { stdio: ["ignore", "pipe", "ignore"] })
      .toString()
      .trim();
    return commit ? `${version}+${commit}` : version;
  } catch {
    return version;
  }
}
process.env["VITE_RENDERLY_VERSION"] = buildVersion();

// Cross-origin isolation: SharedArrayBuffer (the audio clock) and precise timers need it.
const crossOriginIsolation = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
};

export default defineConfig({
  server: { port: 5180, headers: crossOriginIsolation },
  preview: { port: 5180, headers: crossOriginIsolation },
  // No code compiled from text at run time, in the page or its workers, as the content security
  // policy requires (pwa/no-eval.ts).
  worker: { format: "es", plugins: () => [noEval()] },
  // The pack catalogue (index, archives, previews) at packs/, and the manifest and the service
  // worker in production builds only (S2.11).
  plugins: [noEval(), packCatalogue(), pwa()],
  // Scan the dev-only media lab too, so its dependencies are bundled at start-up instead of on its
  // first visit (which reloads the page in the middle of a test).
  // three.js is imported only by the engine's render worker, which the scan does not follow, and it
  // is the engine's dependency, not the app's: name it through the engine (Vite's "linked > dep").
  optimizeDeps: {
    entries: ["index.html", "media-lab.html", "ai-lab.html"],
    include: [
      "@renderly/engine > three",
      "@renderly/ai > @huggingface/transformers",
      "@renderly/ai > onnxruntime-web/webgpu",
      "@renderly/text > harfbuzzjs",
      "@renderly/text > bidi-js",
      "@renderly/text > linebreak",
    ],
  },
});
