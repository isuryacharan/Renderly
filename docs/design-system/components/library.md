# Effects library

The library panel's tabs after **Media**: **Effects**, **Transitions** and **LUTs**, in that
order, each built the same way (toolbar, hint, groups, tiles). It sits on `surface` like any
panel.

- **Transitions:** a tile is the transition 30% of the way from the sample picture into its dusk
  twin. Clicking adds it after the selected clips (on the cut each one ends at); "+" adds it at the
  cut nearest the playhead. No hover preview.
- **LUTs:** the project's own LUTs first, under **In this project**, then the pack filters
  installed in this browser by category; a project LUT copied from an installed filter shows as
  that filter only. A tile is the LUT over the sample picture at full intensity. A second toolbar
  row holds **Import a LUT** (a word with the icon: a rare action). Clicking applies the LUT to the
  selected clips, "+" to the clip under the playhead, and a tile dragged onto a clip applies it
  there. No hover preview.

- **Tabs** sit in the panel's header, in the place of its title: the current one has the 2px
  `accent` underline. Every tab's content stays mounted, so the bin keeps its state.
- **Toolbar:** a search field (the search icon and a word, matching the starts of names, tags and
  categories) and a **Show** menu: All, Favourites, Recently used, then each category.
- **Hint:** one line in `text-tertiary` that says what pointing, clicking and dragging do.
- **Groups:** with All and no search, tiles are grouped by category under a `caption` heading in
  `text-secondary`; otherwise one list (recently used: newest first).
- **Tile:** the effect's thumbnail (16:9 on `viewer`: the item's still from the pack catalogue,
  rendered on the preview footage, or for a pack added by hand the item rendered by the engine on
  the fixed sample picture; never stretched, tinted or dimmed; pointing at or focusing the tile
  plays its looping preview over the still, without sound) and its name in `small`, one button that applies
  the item to the selected clips. Its description is the tooltip. An item that cannot run shows
  **Cannot run** (`danger` icon and word).
- **Store items** (S3.8): items of store packs that are not installed follow the installed ones
  with an **In the store** badge (download icon and word); clicking installs the pack, and they
  have no "+", no drag and no live preview until then. Items of packs no index lists (sideloaded)
  carry **Unreviewed** (`warning`, icon and word). See `store.md`.
- **Tile buttons:** **Favourite** (star, pressed when it is one, `accent-text`) and **Add at the
  playhead** ("+"), icon-only with tooltips, on `surface-raised` with `shadow-popover` in the
  picture's top-right corner. They show on hover and focus; a favourite's always shows.
- **Pointing** at a tile (or focusing it) shows the effect on the selected clip in the viewer;
  leaving puts the picture back. Nothing is recorded: no undo step, nothing saved.
- **Dragging** a tile onto a clip applies it there; onto an empty stretch of an effect track it
  makes an adjustment layer with the effect. The timeline outlines the target with a dashed
  `selection` line over `selection-edge` and says what will happen in an amber badge.

## In code

- **Styles**: `packages/ui/src/styles/components/library.css` (`.r-library`, `__toolbar`,
  `__search`, `__show`, `__hint`, `__empty`, `__group`, `__heading`, `__items`, `__item`,
  `__apply`, `__thumb`, `__name`, `__actions`, `__favourite--on`; `.r-panel__header--tabs`)
- **App**: `apps/editor/src/effects/EffectsLibrary.tsx` (one panel per tab, given a
  `LibrarySource`), `apps/editor/src/luts/LutLibrary.tsx`; actions `effects.apply`,
  `effects.addAtPlayhead`, `effects.favourite` (every tab), `transitions.apply`,
  `transitions.addAtPlayhead`, `luts.apply`, `luts.addAtPlayhead`, `luts.import`
- **Preview**: `docs/design-system/preview/index.html`
