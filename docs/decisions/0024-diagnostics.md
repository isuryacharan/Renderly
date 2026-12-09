# 0024. Opt-in diagnostics: anonymous crash reports and action counts, sent only when turned on

- Status: Accepted (owner, 2026-12-09)
- Date: 2026-12-09
- Slice: none (owner request; spec §11 "No telemetry by default. Opt-in, anonymous, documented in
  the repo", and the 1.0 plan's opt-in telemetry)

## Context

The hosted editor went live in December 2026. The owner wants to understand crashes and how the
editor is used. The landing page counts its own visits with cookieless analytics, but the editor
has none. AGENTS.md allows telemetry only when the person opts in.

A page-view beacon on the editor was considered and refused. It would only count that the editor
was opened (hash routes), it sees no errors, and it would run without asking.

## Options

- **A page-view beacon on `/app/`.** Easy, but it answers neither question and breaks the opt-in
  rule.
- **A third-party error-tracking SDK.** Grouped crashes and a dashboard, but a new dependency
  that sends to another company, and hard to limit to what is listed here.
- **Our own small reporter (chosen).** Uses what the app already detects (decisions 0021 and
  0022: error boundaries, stray errors, context losses, worker restarts, export failures) and
  the actions registry for counts. About 300 lines, no dependency. Reports go to an address the
  hosting chooses.

## Decision

`apps/editor/src/diagnostics/`. One session per page load records, in the tab's memory:

- crashes of the app or of a panel, errors no code caught, GPU contexts lost and graphics
  turned off, preview restarts and stops, export results (the job kind and the codecs asked for);
- how many times each action ran, by its registry id (`Actions.onRun`);
- with the first report only, the machine in broad classes: browser family and major version,
  operating system, device tier, memory, cores, bitness, software GPU, hardware decoders.

Messages are scrubbed before they are kept (`scrub` in `report.ts`). Web addresses, paths,
quoted text, file names and long ids become `<url>`, `<path>`, `<text>`, `<file>`, `<id>`.
Source file names stay, and so does the shape of the error. One known limit: an unquoted file
name with spaces loses only its last word. Repeats are counted, not kept twice; at most 100
distinct events a session. The session id is random and never stored, so visits cannot be linked.

Nothing is sent unless the build has an address (`VITE_RENDERLY_DIAGNOSTICS_URL`) and the
person turned diagnostics on. A build without an address asks nothing and shows no setting. With
one, a banner asks once (Send reports / No thanks / What is sent), and the choice is kept in
localStorage under `renderly:diagnostics:v1`. The Diagnostics dialog (home toolbar, palette
action `help.diagnostics`) changes it and shows the next report exactly as it would be sent.
Reports are a JSON POST by `sendBeacon` (falling back to `fetch` with `keepalive`), sent once a
minute while something is new and when the tab is hidden or closed. Each carries only what is new
since the last one. Automated browsers are not asked unless a check passes `?diagnostics-ask`.
Development builds take `?diagnostics=<url>`.

Report format (`schema` 1): `{ schema, app, session, seq, env?, events, dropped, actions }`;
events are `crash`, `error`, `gpu`, `preview` and `export`, each with `at` (ms since the page
loaded) and `count`. `app` is `VITE_RENDERLY_VERSION` when the build sets it.

## Consequences

- The hosted deployment receives and keeps the reports. Its receiver is a same-origin Netlify
  Function, so the editor's security headers need no change. Renderly's code has no address.
- The landing page and the FAQ must say that the editor sends nothing unless diagnostics are on.
- New events need a line here and a case in `report.ts`; a changed field bumps `schema`.
- Checks: `report.test.ts` (scrubbing, counting, what is new), and
  `pnpm test:app --only diagnostics`. That check sees nothing sent before the person is asked or
  after "No thanks"; when on, the report sent equals the one shown, has no names or paths, and a
  second report follows when the tab is hidden. A beacon sent while the page closes is not checked
  (Playwright does not intercept it); the hidden path uses the same send.
