// Browser-test helpers for the design system's tabs. A tab row shows the tabs that fit and puts
// the rest behind "More" (`Tabs` in @renderly/ui/react), so a test chooses a tab the way a person
// would: from the row when it is there, else from the menu. A rail (`RailTabs`, the library)
// shows every tab.

/** Chooses the tab `name` of the tab list `list` (its accessible name). */
export async function chooseTab(page, list, name) {
  const tablist = page.getByRole("tablist", { name: list });
  const tab = tablist.getByRole("tab", { name, exact: true });
  if ((await tab.count()) > 0) return tab.click();
  await tablist.locator("xpath=..").locator("button.r-tabs__more").click();
  await page.getByRole("menuitem", { name, exact: true }).click();
}

/**
 * Every tab the list offers, in order: shown or behind "More" for a tab row, all of them for a
 * rail (the library), which always shows every tab.
 */
export function tabNames(page, list) {
  return page.getByRole("tablist", { name: list }).evaluate((el) => {
    const measured = [...(el.parentElement?.querySelectorAll("[data-measure]") ?? [])];
    const tabs = measured.length > 0 ? measured : [...el.querySelectorAll('[role="tab"]')];
    return tabs.map((x) => x.textContent);
  });
}
