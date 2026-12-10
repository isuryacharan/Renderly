# 0027. The user guide: Markdown in the repository, linked on GitHub by default

- Status: Accepted (owner, 2026-12-10)
- Date: 2026-12-10
- Slice: R.4

## Context

Renderly 1.0 needs a user guide, a pack author guide with a tutorial per item type, and notes for
contributors. The guide has to describe the app as it is, so it must not drift from the code, and
the app should link to it. Renderly runs offline once installed, sends nothing it is not asked to
(AGENTS.md, privacy defaults), and has no domain yet (open question 2).

## Options

1. **Markdown in `docs/guide/`, the app links to it where it is published.** Read on the code
   host or any site that serves the folder; no dependency. Costs: the links need network.
2. **Ship the guide in the build**, rendered to HTML. Works offline. Costs: a Markdown renderer
   (a dependency) or a build step of our own, a larger service-worker cache, and a second copy of
   every page to keep in step.
3. **A guide written inside the app** (dialogs, the catalogue). Translatable through the i18n
   catalogue. Costs: long prose in string tables, and nothing to read outside the app (for packs
   authors and contributors in particular).

## Decision

Option 1. The owner chose (2026-12-10) to link to the public repository on GitHub, which shows
Markdown as pages, so every build has working help links with no setting.

- The guide is Markdown under `docs/guide/` (one page per area, `README.md` the index); the pack
  author guide stays `docs/packs/authoring.md`, and contributor notes are `docs/architecture/`.
- The default address is `https://github.com/isuryacharan/Renderly/blob/main/docs/guide/{page}.md`
  (`DEFAULT_GUIDE` in `apps/editor/src/help/guide.ts`). `VITE_RENDERLY_GUIDE_URL` overrides it for
  forks and mirrors: a folder whose `<page>.md` files are the pages, or an address with `{page}`
  where the page's name goes (for a site serving HTML). Set to an empty string, it turns the help
  links off; the actions then say why and the toolbar button is hidden.
- The help actions are ordinary registry actions (`apps/editor/src/actions/help-actions.ts`):
  **User guide** and one per page, group Help, no default keys, opening the page in a new tab.
  The toolbar shows **User guide** whenever the build has an address (by default, always); the
  palette always lists them. Nothing is fetched until a person opens a link.
- What can be generated is generated and tested: the shortcuts page (`pnpm docs:shortcuts`, from
  the actions registry and the keymap presets), the tutorials' files shown in the pack guide (equal
  to the tutorial packs, which must validate), and every repository path and relative link in the
  guide, the architecture notes and the pack guide (`scripts/docs.test.mjs`).

## Consequences

- The links show the guide on `main`, which can describe features a released build does not have
  yet (or no longer has). A deployment that pins a commit can point the variable at that commit's
  `docs/guide/` instead.
- The address names the repository: if it moves or is renamed, the default changes in code (and
  GitHub's redirects cover a rename in the meantime).
- The guide is English only. The app's own words go through the i18n catalogue; the guide would
  need translated copies of its pages.
- Offline, the help links do not open. The keyboard shortcuts dialog and its printed sheet, the
  tour and the command palette still work offline.
- The guide's prose (as opposed to its generated parts) is checked only for the files and headings
  it names. A change to the interface's words can still leave a page behind; reviewers check the
  guide when a pull request changes what people see.
- Revisit when there is a domain: the web store site could serve the guide as HTML from the same
  Markdown, and the address would point there.
