# Changelog

Every release of Renderly, newest first. Versions follow Semantic Versioning (MAJOR.MINOR.PATCH;
see `docs/decisions/0030-releases-and-updates.md`). A release is cut only when its version has a
section here: draft one from the merged pull requests with
`node scripts/release.mjs changelog <version>`, then edit it into plain words for people.

## [Unreleased]

### Added

- Production hosting headers written by the build (`_headers`): a strict content security policy,
  cross-origin isolation and caching rules (decision 0029).
- Versioned releases: this changelog, `scripts/release.mjs` and a release workflow that cuts a
  release and rolls back to an earlier one (decision 0030).
- "A new version is ready": an update never interrupts an open project (decision 0030).
- "Report a problem": a report the person reads first, then copies or opens as an issue.
- The 1.0 project format, documented (`docs/schema/README.md`, decision 0031).

### Security

- Field paths refuse `__proto__`, `constructor` and `prototype` (a project file could have
  changed every object in the tab). Pack archives are limited to 4,096 entries and 128 MB
  unpacked. A build that names a store must name its signing key. See
  `docs/release/security-review.md`.

## [0.9.0] - 2026-12-10

The development history before 1.0 (not tagged as a release): every merged pull request.

### Changes

- R.2, R.3, R.4: performance and stability, browser coverage, documentation (#57)
- Decision 0025 (interface scale) accepted (#56)
- R.1: the full-screen Escape check passed (#55)
- MEMORY: R.1 merged (#54)
- R.1 tier-1 sweep: timeline and viewer, export and home, picture backgrounds and mask shapes, interface scale (#53)
- Opt-in diagnostics: anonymous crash reports and action counts (#52)
- Registry comment: link the run's artifact; drop reserved mix from the vocabulary (#50)
- MEMORY: the first store pack is live (#51)
- Editor check: wait for the name field before typing (#49)
- MEMORY: the pack store is live (#48)
- Registry public key; rename dialog selection fix (#47)
- Store on GitHub Pages: load store pictures in CORS mode (#46)
- Play a timeline of text alone (#45)
- Project covers on the home screen (#43)
- Editor checks: say what a timed-out wait was waiting for (#44)
- Caption looks: font, size and placement of captions in the inspector (#42)
- Library tabs on a rail; verify --changed; two checks fixed (#41)
- Robustness: survive GPU crashes and run on low-spec machines (#40)
- M4 leftovers: model memory, text HUD, export waits for fonts, pack docs (#39)
- M4: text and captions (S4.1–S4.8) (#38)
- M3: authoring tools, registry, stores, scripted sandbox, more item types (S3.6-S3.10) (#37)
- MEMORY: pull request #35 merged; preview footage per effect for later (#36)
- Owner's change requests of 2026-11-30 (all 11) (#35)
- M3: pack format, runtime, transitions, effects library, versions and cache (S3.1–S3.5) (#34)
- M2: masks and chroma key, export, editing depth, shortcuts and layouts, app quality (S2.7–S2.11) (#33)
- M2: basic colour (S2.6) (#31)
- Send cross-origin isolation headers on static hosting (#32)
- Magnetic main track (#30)
- M2: speed (S2.5) (#29)
- M2: audio mixing (S2.4) (#28)
- M2: compositing basics (S2.3) (#27)
- Fix keys and edits lost while the engine loads; verify a slow engine start (#26)
- M2: keyframes (S2.2) (#25)
- M2: inspector and transform (S2.1) (#24)
- Fix a seek racing a file open; wait for conditions in the trim check (#23)
- Add the M1 exit in a disk folder to the manual check (#22)
- M1: actions registry and shortcuts (S1.9) (#21)
- Add pnpm verify: CI's checks locally, cold, with slow seeks and repeats (#20)
- Fix the page reload behind the flaky timeline test; batch narrow clips (#19)
- M1: evaluator and playback (S1.8) (#18)
- Make the timeline test's bin drags reliable (#17)
- M1: canvas timeline (S1.7) (#16)
- M1: media bin (S1.6) (#15)
- Design system: icons (Tabler Icons) (#14)
- M1: app shell and home screen (S1.5) (#13)
- M1: project storage (S1.4) (#12)
- M1: timeline editing commands and queries (S1.3) (#11)
- M1: commands, project store and undo (S1.2) (#10)
- M1: time, ids and schema (S1.1) (#9)
- M0: benchmarks and engine decision (S0.9) (#8)
- M0: streaming export (S0.8) (#7)
- M0: scrubbing (S0.7) (#6)
- M0: multiple layers (S0.6) (#5)
- M0: cuts across files (S0.5) (#4)
- M0: audio clock (S0.4) (#3)
- M0: render worker (S0.3) and project README (#2)
- M0: repository scaffold (S0.1) and decode worker (S0.2) (#1)
