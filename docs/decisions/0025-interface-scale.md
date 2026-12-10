# 0025. Interface scale: CSS zoom on the root, canvases sized and hit through their zoom

- Status: Accepted (owner, 2026-12-10)
- Date: 2026-12-10
- Slice: R.1 tier-1 sweep, gap G13 (spec §9.10 "Light and dark themes; interface scale")

## Context

People need the whole interface larger or smaller: text, controls, spacing and panels together,
as one setting of 90 %, 100 %, 110 %, 125 % or 150 %. Most of the interface is CSS built from the
tokens (all in px), but every surface redrawn per frame is a canvas: the timeline, the viewer
overlay, the meters, waveforms and filmstrips (inside the timeline), the curve, gradient and speed
editors and the caption word strip. Each canvas sizes its backing store from its CSS size times
`devicePixelRatio` and maps pointers with `clientX - getBoundingClientRect().left`. A scale must
leave those sharp and exact.

Measured first (Edge 158 and Chrome 158, headless, device scale 1 and 1.25, a 200 × 100 px canvas
100 px from the left, `zoom` on `<html>` at 0.9, 1 and 1.5; the pointer pressed 50 of the
canvas's own px in):

| Under `zoom: z` on the root | Reports |
|---|---|
| `getBoundingClientRect()`, `clientX`, `offsetX`, `innerWidth` | window pixels: rect width 300 and left 150 at 1.5, `clientX - left` = 75, `offsetX` = 75 |
| `clientWidth`, `ResizeObserver` `contentRect` | the element's own CSS pixels: 200 at every zoom |
| `devicePixelRatio` | unchanged (1 or 1.25) |
| `devicePixelContentBoxSize` | zoom included: 300 at 1.5, 180 at 0.9 |
| `element.currentCSSZoom` | 1.5 (0.9 reads 0.8999999761581421); 1 while the element is `display: none` |
| `100vh` / `100vw` inside the zoomed root | multiplied: 900 × 1500 in a 600 × 1000 window |
| `style.left` on a popover in the top layer | multiplied: 10 px lands at 15 |

So under root `zoom` a canvas's own pixels and window pixels differ by exactly its
`currentCSSZoom`, and nothing else changes.

## Options

- **CSS `zoom` on the root.** Every token, component style, inline px size and saved panel width
  scales at once with no change to them. Costs, all found by the measurements and a search for
  `clientX`, `getBoundingClientRect`, `devicePixelRatio`, `innerWidth` and `vh`: each canvas
  multiplies its backing ratio by its zoom and divides pointer offsets by it (8 canvases); code
  that measures in window pixels and sets lengths in CSS pixels divides by it (popover placement,
  the select list's minimum width, the splitter, the tab row's fit); the 11 styles in viewport
  units divide by `--ui-scale`. Standardised zoom is in Chromium 128+ and Firefox 126+; Safari's
  older `zoom` behaves differently, so the setting is offered only where `currentCSSZoom` exists.
- **Tokens in rem and a root font size.** Exact for the DOM with no pointer changes, but it scales
  only what is written in rem: `build-tokens.mjs` would emit rem, every px literal in the
  component styles, `app.css` and inline React styles (borders, panel and track sizes) would need
  converting, and the canvases draw with `tokens.ts` numbers in px, so text and rows drawn in the
  timeline, meters and editors would stay the same size unless each one multiplied its drawing by
  the scale. Much more code, and the canvases need work either way.
- **The browser's own page zoom.** Not settable by a page.

## Decision

CSS `zoom` on `<html>`, set from `apps/editor/src/scale.ts` before the app's first render
(`main.tsx`, next to the theme), with `--ui-scale` for styles in viewport units. The setting is
`{ version: 1, scale }` in localStorage under `renderly:ui-scale:v1`; anything broken, another
version or a scale outside the five steps reads as 100 %. Another tab's change follows through
the `storage` event.

`@renderly/ui/react` gains `cssZoom(element)`, `localPoint(element, event)` and
`windowPoint(element, x, y)`. Every canvas uses `devicePixelRatio × cssZoom(canvas)` as its
backing ratio and `localPoint` for pointers; test hooks that report page positions use
`windowPoint`. The timeline and overlay resize on a scale change (`onScaleChange`); the meters
check their size every frame; the React canvases render again through `useUiScale()`. The
picture's own canvas already sizes from `devicePixelContentBoxSize`; its fallbacks multiply by the
zoom too. Viewer panning stays in window pixels times `devicePixelRatio`, which is the picture's
device pixels at any scale. A label scrub on a property row stays one step per window pixel.

Five actions, `interface.scale90` to `interface.scale150` ("Interface size 125%"), group Layout,
no default keys (Ctrl with = and - is the browser's page zoom), pressed when current, are at the
end of the toolbar's layout menu and in the command palette. Home has an "Interface size" field
beside the theme switch.

Saved layouts keep their sizes in CSS pixels, so a panel keeps its width relative to its own
content: at 150 % a 320 px inspector is 480 window pixels and its rows fit as they did at 100 %.
No layout upgrade is needed; on a small window at a large scale the viewer gets what is left, as
it does today on a small window.

## Consequences

Measured after the change (Edge 158, 1600 × 900, device scale 1; the timeline canvas): backing
store 1467, 1452, 1415 and 1379 px wide at 90, 100, 125 and 150 %, equal to its width on screen
(1467, 1452, 1415, 1378.5), against a CSS width of 1630, 1452, 1132 and 919 px; no vertical
overflow at any scale. Screenshots and an enlarged crop of the timeline at 150 % in
`test-results/r1-scale/` (not committed).

- A new canvas or pointer handler must use `cssZoom` / `localPoint`; `clientX - rect.left` alone
  is wrong by the scale. A new style in viewport units divides by `var(--ui-scale, 1)`.
- `currentCSSZoom` reads 1 on an element that is not rendered, so measure a shown element.
- `pnpm test:app --only "interface scale"` checks hit-testing, a drag, a viewer handle, three
  backing stores, the reload and the accessibility check at 90 % and 150 %.
- Floating things at 150 % (Edge and Chrome, 1600 × 900, measured in the page): a toolbar
  tooltip, the layout menu and the Blending select's list sit inside the window, under their
  anchor and overlapping it horizontally, with a gap of 6 window px (the 4 px gap is in CSS
  pixels, so it scales too; the select list is exactly its field's 330 px); the command palette
  (380-1220 × 108-763) and the export dialog (470-1130 × 51-849) lie inside the window.
- Not done: Safari (no standardised zoom) keeps 100 %; scaling the exported or previewed picture
  is not part of this (the picture's pixels follow the viewer's size, as before).
