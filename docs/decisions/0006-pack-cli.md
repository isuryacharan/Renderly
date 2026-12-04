# 0006. The pack CLI runs the workspace's TypeScript through Node, with no build step

- Status: Proposed
- Date: 2026-12-04
- Slice: S3.6 (authoring tools)

## Context

`renderly-pack` (`packages/cli`) must run the exact validator the app runs (`validatePack` in
`@renderly/packs`), so the CLI, the app and the registry's CI always agree. `@renderly/packs` is
TypeScript source with extensionless imports, written for a bundler, and uses parameter
properties. Plain `node` cannot import it: its default type stripping refuses parameter
properties and its resolver needs file extensions. The registry's CI (S3.7) will run the CLI
from a checkout, so whatever runs it must be simple and dependable there.

## Options

1. **Bundle the CLI** with Vite (already in the repository) into one `.mjs`. Works with any Node,
   but adds a build step before every run and a generated file that can go stale against the
   validator it copies.
2. **A TypeScript runner** from npm (a loader that compiles on the fly). One more dependency for
   what Node can now do itself.
3. **Node's own TypeScript support plus two small module hooks** (`packages/cli/bin/ts-hooks.mjs`):
   a resolve hook that retries extensionless relative imports with `.ts` and `/index.ts`, and a
   load hook that turns `.ts` into JavaScript with `stripTypeScriptTypes(…, { mode: "transform" })`
   from `node:module`. No build, no dependency, the sources run as they are.

## Decision

Option 3. `bin/renderly-pack.mjs` registers the hooks and imports `src/main.ts`; in the repository
it runs as `pnpm pack:cli <command>`. `scripts/make-pack-previews.mjs` uses the same hooks to
share the CLI's preview driver (`src/previews.ts`) instead of keeping its own copy. Node marks
`stripTypeScriptTypes` experimental; the hooks drop that one warning so tools reading the output
see only the CLI's own.

## Consequences

- The validator the CLI runs is always the one in the checkout: nothing to rebuild or forget.
- It needs Node 22.13 or later (`stripTypeScriptTypes`); the repository asks for Node 22+, and it
  is tested on Node 24. If Node changes the experimental API, the load hook is the one place to
  change, and option 1 remains a fallback.
- The CLI runs from a repository checkout, not as a published npm package. `preview` also needs
  the repository: it drives the spike's previews page and the preview footage. Publishing the
  CLI on its own (with a bundle) can wait until the registry exists (S3.7) and asks for it.
