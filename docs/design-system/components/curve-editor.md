# Curve editor

A curve editor shapes a value over time inside an inspector section: today the speed curve of a
clip.

- A canvas the width of the section and `curve-editor` tall, on the `field` fill with a 1px
  `border` and `radius-sm`.
- The speed curve uses a log scale from 0.1× (bottom) to 10× (top), so slowing down and speeding
  up by the same factor look the same. Grid lines at 0.1×, 0.25×, 0.5×, 2×, 4× and 10× are
  `border`; 1× is `border-strong`. Labels are 10px Geist Mono in `text-tertiary`.
- The curve is a 2px `accent` line. Points are 4px circles filled with `thumb` and edged with
  `border-strong`; the selected point is `accent` edged with `on-accent`, one pixel larger.
- The playhead, when it is over the clip, is a 1px `playhead` line.
- Drag a point to move it (the end points move up and down only), double-click the curve to add
  a point on it (the curve keeps its shape), double-click a point to remove it. A drag is one undo
  step; Escape cancels it.
- Keyboard: the selected point's value and position are property rows under the canvas, so
  everything the pointer does can be done by typing. The canvas has an accessible name that lists
  the points.

## In code

- **Styles**: `packages/ui/src/styles/components/curve-editor.css` (`.r-curve-editor`)
- **React**: `SpeedCurve` in `apps/editor/src/inspector/SpeedSection.tsx`; colours from
  `packages/ui/src/tokens.ts`
