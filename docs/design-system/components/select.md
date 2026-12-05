# Select

A select picks one value from a list: a blend mode, a mask shape, a frame rate, an export preset. The design system draws it, never the browser, so the closed field and the open list look the same on every system and in both themes.

**Closed**, a select is a field (see `field.md`): a recessed `field` well with a 1px `border` hairline, `radius-md` (`radius-sm` at the small size), the chosen option's label in `text`, and a 16px chevron in `text-tertiary` at the right. Hover strengthens the edge to `border-strong`. Focus, and an open list, replace the edge with a 1px `focus` line and a 2px `accent-subtle` halo.

**Open**, the list is a menu (see `menu.md`) floating on `surface-raised` with `shadow-popover`, at least as wide as the field, below it (above when there is no room). Options are `control-md` rows. The highlighted option fills with `accent` and its text turns `on-accent`; the chosen option shows a check at the right. A long list scrolls inside itself, up to 320px. The list closes on a choice, on Escape and when focus leaves the field; when the panel under it scrolls it moves with its field, and closes once the field leaves the window.

- Use a select for five or more options, or for options whose names are long. For two to four short options, use a segmented control instead.
- When the value is none of the options, the field says so in `text-secondary`: "Mixed" when the selected clips differ, "Custom", or a prompt such as "Choose an effect…". A prompt is not an option in the list.
- Disabled options use `text-disabled` and are skipped by the keyboard. A disabled select loses its fill, like a disabled field.
- Every select has a visible label, to the left in forms and the inspector, linked to it (`<label for>`), or an accessible name when the label is elsewhere (a toolbar's "Show").
- Choosing an option is one change: in the inspector, one command and one undo step.

**Keyboard.** Focus stays on the field while the list is open (`role="combobox"` with `aria-activedescendant`), so the field's focus ring stays put.

| Key | Closed | Open |
|---|---|---|
| Down, Up, Enter, Space, Alt+Down | Opens on the chosen option | Down and Up move; Enter and Space choose |
| Home, End | Opens on the first or last option | Go to the first or last option |
| Page Down, Page Up | | Move ten options |
| A letter | Opens on the next option starting with it | Jumps to it; typing quickly matches more letters; the same letter again cycles |
| Escape | | Closes without a change |
| Tab | Moves on | Closes without a change and moves on |

Keys typed into a select never reach the editor's shortcuts; shortcuts with Ctrl, Cmd or Alt still work.

**Library items.** An option may carry a still and a looping preview (a text animation in the inspector): the still sits before the label at 16:9 on `viewer`, 48px wide, and the preview plays over it while the option is highlighted. Such rows grow to fit the still. `onHighlight` tells the consumer which option is highlighted while the list is open, and null when it closes, so the option can be shown on the picture as a hover preview that changes nothing.

The consumer provides the options (value, label, disabled, optional still and preview), the value, the change handler, and where relevant the prompt shown for no value, the size and the disabled state.

## In code

- **Component**: `Select` in `@renderly/ui/react` (`packages/ui/src/react/select.tsx`); its key handling is `select-keys.ts`, with unit tests
- **Styles**: `packages/ui/src/styles/components/select.css`, on top of `field.css` and `menu.css`
- **Classes**: `.r-select` (with `.r-field`, `.r-field--sm`, `.r-field--disabled`), `.r-select__value` (`--placeholder`), `.r-select__list` (a `.r-menu` of `role="option"` `.r-menu__item` rows)
- **Preview**: `docs/design-system/preview/index.html`
