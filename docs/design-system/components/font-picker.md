# Font picker

The font picker chooses a family, and a style of it, from the whole font catalogue (about two
thousand families) and the project's own fonts. Each family's name is drawn in the family
itself, so the list is browsed by eye. It is one component (`FontPicker` in
`apps/editor/src/fonts/`); the fonts dialog holds it today, and the text inspector will hold it.

**Toolbar.** A search field (`r-field`, small) that matches family names without regard to case
or accents, then selects for category, script, which families to show (all, favourites,
recently used, in this project) and the order (most used or by name). Every select has an
accessible name; the line under the toolbar says how many families match, or why none do.

**List.** A recessed `field` well with a 1px `border` line and `radius-md`, eight rows tall. Rows
are `--font-row` (44px) high: the family name in the `font-sample` type style (20px) in its own
font, and under it, in `text-tertiary` caption type, the category, the number of styles,
"Variable" when it has axes, and a badge with an icon and a word for "In project" or "Missing".
A star at the right marks a favourite (`accent-text` when on; the action `fonts.favourite`).

- Hover fills a row with `surface-hover`; the chosen row with `accent-subtle`.
- Until a family's preview font has loaded, its name shows in the interface typeface. Previews
  load only for rows on screen, once scrolling has rested for 120 ms, at most four at a time,
  and only the glyphs of the name (`text=`).
- Only the rows on screen (and six either side) exist in the page; the list has
  `contain: strict`, so scrolling the whole catalogue lays out nothing else.

**Chosen family.** Under the list, after a `border` line: the family's name, its category,
licence and scripts, then the style. A variable weight is a property row (see
`property-row.md`); fixed weights are a select. Other axes (width, optical size and the rest)
are property rows named by the catalogue's axis names. Italic is a checkbox when the family has
italics.

**Project fonts.** The dialog lists the project's faces below the picker: name and weights, the
scripts saved, and the state as a badge with an icon and words: "Saved in the project", "From a
file", or "Missing: shown in <family>" (`warning`). Each has a remove button (`fonts.remove`).

**Keyboard.** Tab reaches the search, the selects, the list and the style controls. In the list,
Down and Up move between families, Page Down and Page Up move a page, Home and End go to the ends;
Enter or a click chooses. The star is its own button in the row.

The consumer provides the catalogue, the chosen value (`{ family, weight, italic, axes }`), the
change handler, and optionally the project's families and the missing ones.
