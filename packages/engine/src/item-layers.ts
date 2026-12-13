// How an effect or generator item is shown on a sample picture, by the library's thumbnails, Pack
// Studio and the preview maker alike: an effect on the picture, a generator on a layer over it
// (so one that is see-through, like film dirt, shows on something).

import type { EffectUse } from "@renderly/core";
import type { EffectItemData } from "./effect-program";
import type { Image, ReferenceLayer } from "./reference";
import { toTransform } from "./timeline";

export function itemLayers(
  picture: Image,
  item: Pick<EffectItemData, "kind">,
  use: EffectUse,
  time: number,
): ReferenceLayer[] {
  if (item.kind !== "generator")
    return [{ image: picture, transform: toTransform({ effects: [use] }), clipTime: time }];
  const transform = toTransform({});
  return [
    { image: picture, transform },
    { image: picture, transform, generator: { use, time }, clipTime: time },
  ];
}
