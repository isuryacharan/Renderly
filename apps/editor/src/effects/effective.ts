// Which effect items the open project runs with (S3.5). Pure, so it is tested without a browser.
//
// The installed items (the example packs, and whatever this browser's pack cache holds) are what
// the add menu offers. A project pins each pack it uses with a content hash, and only that copy
// may run for it: an installed copy of the same version with other contents is left out (its
// effects are missing, not quietly drawn with other files), and the copy the project resolved
// (from its own folder, the cache or the store) is used instead.

import type { EffectItemData } from "@renderly/engine";
import { compareVersions, parseVersion, type PackPin } from "@renderly/packs";

const packVersion = (pack: string, version: string) => `${pack}@${version}`;

/** The items effects run with, by `pack/item@version`. */
export function effectiveItems(
  installed: ReadonlyMap<string, EffectItemData>,
  pinned: ReadonlyMap<string, EffectItemData>,
  pins: readonly PackPin[],
): Map<string, EffectItemData> {
  const pinHash = new Map(pins.map((p) => [packVersion(p.id, p.version), p.hash]));
  const out = new Map<string, EffectItemData>();
  for (const [key, item] of installed) {
    const hash = pinHash.get(packVersion(item.pack, item.version));
    if (hash === undefined || hash === item.hash) out.set(key, item);
  }
  // The project's resolved copy, unless the installed one is the same (same hash: same files; the
  // installed object is kept so the renderer is not handed the item again).
  for (const [key, item] of pinned)
    if (
      pinHash.get(packVersion(item.pack, item.version)) === item.hash &&
      out.get(key)?.hash !== item.hash
    )
      out.set(key, item);
  return out;
}

/** The newest installed version of an item past `version`, if there is one. */
export function newerItem(
  installed: Iterable<EffectItemData>,
  pack: string,
  item: string,
  version: string,
): EffectItemData | undefined {
  let best: EffectItemData | undefined;
  let bestVersion = parseVersion(version);
  if (!bestVersion) return undefined;
  for (const candidate of installed) {
    if (candidate.pack !== pack || candidate.item.id !== item) continue;
    const v = parseVersion(candidate.version);
    if (v && compareVersions(v, bestVersion) > 0) {
      best = candidate;
      bestVersion = v;
    }
  }
  return best;
}
