# Breadcrumb

A breadcrumb shows that what is on screen was opened from inside something else, and gives the way back. It is used for an open compound clip.

- It is a bar `toolbar` high on `surface-raised`, right over the panel whose content it names, with a 1px `border` under it. It shows only while there is a way back: the top level has no breadcrumb.
- It starts with an icon button that goes back one level (`compound-leave`), with its shortcut in the tooltip.
- Then the path, outermost first: each earlier level is a quiet small button in `text-secondary` that goes straight back to it, with a `chevron-right` after it. The last one is what is on screen: plain text in `body-strong` with its icon in `accent-text`, not a button.
- Names are cut with an ellipsis when the path does not fit; every level keeps a part of its name.

Going back puts the person where they were: the same playhead place, zoom and scroll, with the thing they opened selected.

## In code

- **Styles**: `packages/ui/src/styles/components/breadcrumb.css`
- **Implementation**: `apps/editor/src/compound/Breadcrumb.tsx`
- **Classes**: `r-breadcrumb`, `r-breadcrumb__list`, `r-breadcrumb__item`, `r-breadcrumb__name`, `r-breadcrumb__current`
- **Accessibility**: a `nav` with a name around an ordered list; the current level has `aria-current="location"`
- **Preview**: `docs/design-system/preview/index.html`
