# Segmented control and tabs

Segmented controls and tabs switch between a few views or modes of the same thing.

- Use a **segmented control** for two to four mutually exclusive options that change a setting in place, such as preview quality or fit mode. The group sits in a `bg` well with a 1px `border`; the chosen option is a `surface-raised` pill with `text` at weight 600. It is neutral, not accent, because it is a setting and not a selection.
- Use **tabs** to switch the content of a panel, such as the library's Media and Effects, or the inspector's Video, Colour, Effects, Transition, Audio and Speed. The current tab has a 2px `accent` underline and `text` at weight 600; others are `text-secondary`.
- Show only the tabs that apply. The inspector shows the groups the selection has (an audio clip has Audio and Speed; an adjustment layer Video, Colour and Effects), keeps the tab chosen last while the selection has it, and otherwise shows the first.
- Only the current tab's content is in the page. Hidden content is not mounted (or is `hidden`), so Tab never lands in it.
- Tabs inside a panel's body use the small size (`.r-tabs--sm`): `small` type, `space-12` apart. When they do not fit they scroll sideways.
- Keyboard: Left and Right move between tabs and show each one, Home and End go to the ends, and only the current tab is in the Tab order; Tab moves on into its panel. The tab list has a name, each tab names the panel it shows (`aria-controls`), and the panel is labelled by its tab (`role="tabpanel"`, `aria-labelledby`).

Inside an inspector row, use the small size (`.r-segmented--sm`), as tall as the row's other controls. Keep labels to one or two words. If the options do not fit on one line, use a menu instead. Arrow keys move between options; the focus ring uses `focus`.

The consumer provides the options (label and value), the current value and the change handler.

## In code

- **Styles**: `packages/ui/src/styles/components/segmented.css`
- **Classes**: `.r-segmented` with `aria-pressed` buttons (`.r-segmented--icons` when the options are icons alone, each with a tooltip and an accessible name; `.r-segmented--sm` inside an inspector row); `.r-tabs` with `role="tab"` and `aria-selected` (`.r-tabs--sm` inside a panel's body)
- **Component**: `Tabs` in `@renderly/ui/react` (`id` prefixes the tab ids, `controls` names the panel, `size`)
- **Preview**: `docs/design-system/preview/index.html`
