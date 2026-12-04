# Content guidelines

> **Draft for the owner's approval** (open question 7). Reviewers apply these to every pack.

## A pack must

- Be your own work, or work you have the right to release under the licence you name.
- Work as described: its name, description, category and tags say what it does.
- Be a pure function of its inputs, parameters and time (the determinism check enforces it).
- Carry a credit line (`attribution`) when its licence asks for one (CC-BY-4.0).

## A pack must not

- Copy, convert or import code, shaders, looks, LUTs, fonts, icons or presets from other
  products, or describe itself as compatible with, a copy of, or affiliated with another product.
  Techniques from public papers and standards are welcome, written in your own code.
- Name other video editors anywhere (in names, descriptions, tags or comments). Say "native
  editors" or "other editors" instead.
- Contain or show sexual content, hateful symbols or slurs, real people's faces without their
  consent, logos or trademarks of others, or anything illegal.
- Reach the network, track people, or hide behaviour (no URLs, no obfuscated shaders).
- Strobe or flash faster than three times a second at full strength without saying so in its
  description (people with photosensitive epilepsy use the store too).

## Yanking

A published version can be yanked for safety (it crashes, flashes harmfully, breaks a rule
above) or licensing reasons (the author had no right to release it). Yanking adds the version to
`yanked.json` through a pull request with the reason. A yanked version disappears from the store
but stays downloadable, so projects that use it still open; the app warns them. Takedown requests
go to the maintainers by the contact in `REVIEWERS.md`.
