// The web store's one script: the design system's fonts and styles, the page layout, and the
// search box on the home page (it hides the cards that do not match; without script every card
// shows).

import "@renderly/ui/fonts.css";
import "@renderly/ui/styles.css";
import "./site.css";

const search = document.querySelector<HTMLInputElement>("[data-store-search]");
const kind = document.querySelector<HTMLSelectElement>("[data-store-kind]");
const cards = [...document.querySelectorAll<HTMLElement>("[data-store-card]")];
const none = document.querySelector<HTMLElement>("[data-store-none]");

function filter(): void {
  const words = (search?.value ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  const wanted = kind?.value ?? "";
  let shown = 0;
  for (const card of cards) {
    const text = (card.dataset["search"] ?? "").split(/[\s.\-/]+/);
    const kinds = (card.dataset["kinds"] ?? "").split(" ");
    const match =
      (!wanted || kinds.includes(wanted)) &&
      words.every((w) => text.some((part) => part.startsWith(w)));
    card.hidden = !match;
    if (match) shown++;
  }
  if (none) none.hidden = shown > 0;
}

search?.addEventListener("input", filter);
kind?.addEventListener("change", filter);
for (const element of document.querySelectorAll<HTMLElement>("[data-store-script]"))
  element.hidden = false;
