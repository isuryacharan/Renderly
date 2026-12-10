# 0030. Releases and updates: SemVer tags, a release workflow with rollback, updates that wait

- Status: Accepted (owner, 2026-12-10)
- Date: 2026-12-10
- Slice: R.6

## Context

Shipping should be routine: a release cut from CI, a bad one rolled back from CI, and people told
of a new version without losing work. The service worker already waited for every tab of the old
version to close (S2.11); there was no version number, changelog, release process or way for
people to report a problem with the details a maintainer needs.

## Decision

**Versions.** Semantic Versioning, `MAJOR.MINOR.PATCH` with optional `-pre` parts. The root
`package.json` `version` is the source; a release is tagged `v<version>`. Builds report
`VITE_RENDERLY_VERSION`: a release build gets exactly its version, any other build the
package version plus the commit as build metadata (`0.9.0+20c2cd9`). The current development
line is 0.9.0; 1.0.0 is cut when R.6's and the other release slices' checks pass.

**Changelog.** `CHANGELOG.md`, newest first, a section per version. `node scripts/release.mjs
changelog <version>` drafts a section from the pull requests merged since the last tag; a person
edits it. A release cannot be cut without its section.

**Releasing.** `.github/workflows/release.yml`, started by hand, dry run by default, one at a
time:

- *cut*: typecheck, lint, format, unit tests, golden frames on a software GPU and
  `pnpm test:release`; then `scripts/release.mjs cut` checks the version (well formed, equal to
  `package.json`, newer than the last release, not already released, with a changelog section),
  builds the editor stamped with it, packs `renderly-<version>.zip` (deterministic), `SHA256SUMS`
  and `release.json`, tags the commit, creates the GitHub release with those files and posts the
  asset's address and hash to `RENDERLY_DEPLOY_HOOK` when that secret is set.
- *rollback*: `scripts/release.mjs rollback <version>` downloads that release's archive, checks it
  against its `SHA256SUMS` and that it is a whole build, marks it the latest release and posts it
  to the deploy hook. Nothing is rebuilt, so a rollback serves exactly the bytes that were
  released.

A dry run does every check, the build and the packing, and the reads, and prints the commands that
would tag, release or deploy. Workflow inputs reach the script through the environment only.

**Updates.** A new version is found when the page loads, when the tab comes back and every 30
minutes. It is applied by itself only when no project is open in any tab (counted with a shared
Web Lock per open project) and the tab is on the home screen or hidden. Otherwise the app shows
"A new version is ready" (the editor adds that the project stays open on this version until
restart). "Restart to update" (action `app.update`) saves the project, then activates the new
version and reloads into the same project; it is refused, with the reason, while another tab has
a project open. The new service worker only takes over when the page asks
(`renderly:apply-update`), never by itself.

**Report a problem.** Action `help.reportProblem` (toolbar, palette, and the home screen) opens a
report the person reads in full before anything leaves the page: their own description, the app
version, browser and machine in broad classes, which browser features are there, and the events
this tab recorded, scrubbed as diagnostics are (decision 0024). They copy it, or open a new GitHub
issue prefilled with it (`VITE_RENDERLY_ISSUES_URL`, Renderly's own by default; when the report is
too long for an address, it is copied and the issue asks for a paste). Nothing is sent by the app.

## Consequences

- `scripts/release.test.mjs` cuts two releases into a local store and rolls back to the first
  (same bytes live), refuses bad versions, old versions, repeats and a tampered archive, and checks
  the workflow's shape. A dry run of `cut 0.9.0` on this repository and a rollback from a local
  store are recorded in `MEMORY.md`. The workflow itself has not run on GitHub.
- The host must accept the deploy hook's post (version, sha256, asset address) and serve that
  archive; until it does, releases are made and the hosted site is updated as it is today.
- `pnpm test:release` checks the update flow in a browser: version 2 offered without a reload while
  a project is open, refused from another tab, applied by choice into the same project; version 3
  applied by itself on returning home.
