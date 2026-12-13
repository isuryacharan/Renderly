# Property row

The property row is the one pattern for editing a numeric value in the inspector: label, slider, numeric field, keyframe control and reset, on a single `control-sm` line.

Use it for every numeric property, whether built in or generated from a pack's parameter list. Do not invent a different layout for a single property.

- **Label**: `small` in `text-secondary`, truncated with an ellipsis. Dragging on the label scrubs the value.
- **Slider**: the Field slider — a 4px `groove` track with an `accent` fill and a 14px `thumb` knob with `shadow-thumb`. A drag is one undo step and pauses playback when it starts.
- **Field**: the Field numeric well at `control-sm` — `field` fill, 1px `border` hairline, `radius-sm`, value in `timecode`, right-aligned and tabular, unit in `text-tertiary`. Drag sideways to scrub, click to type. Enter commits, Escape cancels, arrow keys step, Shift steps finely.
- **Keyframe**: an 8px diamond with three states — filled `accent` when the playhead is on a key, outlined `accent-text` when the property is animated, outlined `text-tertiary` when it is not. A click adds a key at the playhead, or removes the one there; right-click (or the menu key) opens the easing menu: linear, ease in, ease out, ease in and out, auto, hold. When the property is animated, narrow arrows either side jump to the previous and next key; they are hidden when there is none that way. A section header may carry the same control as a group key for all its properties.
  A property that can never be keyed where it is shown (an audio effect on a track or the master) leaves the slot empty instead (`keyable={false}`), so its row still lines up with keyed rows.
- **Expression**: a property that can follow an expression or another clip's property offers "Expression or link…" first in the keyframe control's right-click menu. While it has one, the slider gives way to a button with the expression's text (`accent-text`, monospace, the expression icon, cut short with an ellipsis and whole in its tooltip); pressing it opens the expression window. The field shows what the expression gives and cannot be typed in, unless the expression uses `value`: then it shows and sets the property's own value. The reset button becomes "Remove the expression". Under it in the menu, "Keyframes from a sound…" opens the window that makes keyframes from a clip's sound. Several selected clips with different expressions show "Mixed expressions".
- **Reset**: returns the property to its default. Double-clicking the slider does the same.

With several clips selected and differing values, the field shows an en dash, the track has no fill and the knob is a hollow `groove` ring.

The consumer provides the label, value, range, step, unit, default, the keyframe state and the change handlers (begin, preview, commit).

A property that is a choice, not a number (a blend mode, how a clip fits), uses the **choice row**: the same label column, then a select field or a small segmented control at `control-sm`. A choice has no slider and no keyframe.

## In code

- **React**: `PropertyRow`, `PropertySection` and `KeyframeControl` in `@renderly/ui/react`. A row reports a drag as `onBegin`, `onPreview` and one `onCommit` (make it one undo step), and typing or reset as a single `onCommit`. Dragging the label moves one step per pixel (at least 1/2000 of the range); Shift is ten times finer.
- **Expressions**: pass `expression` (an `ExpressionState`: the text, a tooltip detail, whether it uses `value`, and what edits and removes it); leave it out where a property cannot have one. `typedRange` lets typing go past the slider's ends.
- **Logarithmic rows**: `scale="log"` for ranges that span decades, such as frequencies (20 Hz to 20 kHz): the slider and a label drag move evenly over ratios (a label drag 1/500 of the slider a pixel), so 80 Hz to 1 kHz gets as much travel as 1 kHz to 12.5 kHz. Typed values, steps and stored values are as on a linear row.
- **Styles**: `packages/ui/src/styles/components/property-row.css`
- **Classes**: `.r-property-section`, `.r-property-row` (`.r-property-row--choice` for a choice), `.r-property-row__label`, `.r-keyframe` (with `--animated`, `--on`)
- **React** (choice): `PropertyChoice` takes the label and the control as children.
- **Preview**: `docs/design-system/preview/index.html`
