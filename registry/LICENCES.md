# Licence allow-list

> **Draft for the owner's approval.** The list is Renderly's (AGENTS.md, spec §8.3); the checks
> read it from Renderly's validator (`ALLOWED_LICENCES` in `packages/packs/src/licences.ts`), so
> this page and the checks cannot disagree.

Every pack declares one SPDX licence in `pack.json` (`license`); an item may name its own. Only
these are accepted:

| SPDX id | Notes |
|---|---|
| `MIT` | |
| `Apache-2.0` | |
| `BSD-2-Clause` | |
| `BSD-3-Clause` | |
| `CC0-1.0` | Public domain dedication. |
| `CC-BY-4.0` | Needs an `attribution` line; the app lists it in its Attributions panel. |
| `OFL-1.1` | Fonts only. Refused until font items exist (M4). |

GPL, AGPL, non-commercial and no-derivatives licences are refused: projects made with a pack must
be free to use commercially and to remix.
