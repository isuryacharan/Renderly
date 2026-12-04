# Pack store

Where people find and install packs (effects, transitions, LUTs), install one from their own
computer, and see what their project asks them to credit. It shows in three places: a wide dialog
in the editor (toolbar **Pack store**), a screen of its own (`#/store`, from home and from the web
store's **Open in Renderly**), and the web store's pages, which use the same classes.

- **Bar:** tabs **Browse** and **Installed**, then, after a spacer, "From your computer" in
  `text-tertiary` and **Install a pack from a folder** and **Install a pack from a file** (words
  with icons: rare actions).
- **Filters (Browse):** a search field (the search icon, matching the starts of words in names,
  authors, tags and categories) and two selects: kind (Everything, Effects, Transitions, LUTs) and
  category.
- **Banner:** above everything, when there is no store set up (info), the store cannot be reached
  and the list is the one kept from the last visit (warning), or the list could not be read
  (danger). Always the icon and a sentence.
- **Card:** the first item's still (16:9 on `viewer`, never stretched or tinted; the pack icon
  when there is none), the name in `body-strong`, "by" the author and the kinds in `small`
  `text-tertiary`, then marks. The whole card's upper part is one button that opens the pack's
  page. Cards sit on `surface` with a 1px `border` ring and `radius-lg`.
- **Marks** are badges with an icon and a word: **Version x installed** or **Included with
  Renderly** (check), **Installing…** (download), **Used in this project** (linked),
  **Unreviewed** (`warning` colour, the unreviewed icon, with a tooltip saying it was installed
  from a folder or a file), **Withdrawn** (`danger`, with the reason as tooltip).
- **Pack page:** a back button (icon only, "Back to the store"), the name in `heading`, the
  author, marks, then the main action: **Install** (primary), **Update to x** (primary) and
  **Uninstall**. Then the description, a facts list (licence, credit line, version, download size,
  published, pack id; numbers in `timecode`), the items (stills; pointing at or focusing one plays
  its preview over the still), and the versions as rows, each with **Install x** unless it is
  installed or withdrawn.
- **Installed:** one row per installed pack version that is not one of the app's own: the name
  (opens its page), version and kinds, marks, **Update to x** when the store has a newer one, and
  **Uninstall** (its accessible name names the pack).
- **Library:** store items that are not installed show in the library's tabs with the badge **In
  the store** (download icon). Clicking installs the pack; there is no "+" button, no dragging and
  no live preview on the clip until it is installed (the animated preview still plays). Items of
  unreviewed packs carry the **Unreviewed** badge.
- **Attributions** (toolbar, credits icon): a wide dialog listing, under **Used in this project**,
  each pack the project uses that asks for credit (its credit line in `body-strong`, then name,
  version and licence), the same as text in a read-only field, and under **Installed in this
  browser** the other installed packs that ask for credit. **Copy as text** is the primary action.
- Success messages are info toasts ("Credit Tint installed."); failures are danger toasts that say
  why.

## In code

- **Styles**: `packages/ui/src/styles/components/store.css` (`.r-store`, `__bar`, `__search`,
  `__grid`, `__card`, `__open`, `__cover`, `__name`, `__meta`, `__marks`, `__rows`, `__row`,
  `__rowname`, `__page`, `__head`, `__facts`, `__items`, `__item`, `__credits`, `__credit`,
  `__creditsText`; `.r-store-screen`)
- **App**: `apps/editor/src/store/` (`StoreBrowser.tsx`, `StoreWindows.tsx`, `pack-store.ts`,
  `library-entries.ts`); actions `store.open`, `store.attributions`, `store.install`,
  `store.update`, `store.uninstall`, `store.sideloadFolder`, `store.sideloadZip`, `store.refresh`,
  `store.copyCredits` (`apps/editor/src/actions/store-actions.ts`)
- **Web store**: `apps/store-site` (pages generated from the index with the same classes)
- **Icons**: `store`, `download`, `credits`, `unreviewed`, `pack`
