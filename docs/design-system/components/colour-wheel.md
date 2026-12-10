# Colour wheel

A colour wheel sets a push towards a hue: the lift, gamma, gain and offset wheels in the
inspector's Colour tab. The point's direction is the hue, its distance from the centre how far.

- A round canvas `colour-wheel` across (112px). Its hues run red at the top, clockwise through
  yellow, green, cyan, blue and magenta; they fade to the `field` fill towards the centre, where
  the push is small. The hues are the content being picked, not interface colours, so they are
  the only literal colours the control draws.
- A 1px `border-strong` rim and 1px `border` cross hairs through the centre.
- The point is a 5px circle: `thumb` edged with `border-strong` in the centre, `accent` edged
  with `on-accent` once it has moved, with a 1.5px `accent` line from the centre. It grows a pixel
  while dragged.
- The wheel's name sits over it. Wheels sit side by side in a grid (`.r-colour-wheels`), as many
  as fit the section's width. A wheel's luminance is a property row named after the wheel, under
  the wheels with a "Luminance" group title: a property row needs the section's full width. The
  section's reset button puts every wheel back.
- **Dragging moves the point by the pointer's movement, not to the pointer.** A click therefore
  never jumps the point, and holding **Shift** (the fine-adjust modifier) makes the point follow
  a tenth of the movement, from the moment it is pressed until it is let go, without starting a
  new drag. A drag is one undo step; Escape cancels it.
- Double-click, Home, Delete or Backspace put the point back in the centre (one undo step).
- Keyboard: arrows move the point 0.02 (Shift: 0.002) in that direction. The control is a
  `slider` whose value is the distance in percent and whose value text gives the hue in degrees
  and the amount ("Lift: towards hue 30°, 40%", or "Lift: centre"); its name is "Lift colour", so it is told
  apart from the luminance row "Lift".
- Read-only projects show the wheel at half opacity; it takes no input.

## In code

- **Styles**: `packages/ui/src/styles/components/colour-wheel.css` (`.r-colour-wheel`,
  `.r-colour-wheels`)
- **React**: `ColourWheel` in `packages/ui/src/react/wheel.tsx` (with `moveWheel`, `clampToDisc`
  and `wheelReading`); used by `apps/editor/src/inspector/ColourDepthSection.tsx`. Colours from
  `packages/ui/src/tokens.ts`.
