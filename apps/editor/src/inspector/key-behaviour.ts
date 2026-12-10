// The keyframe menu's before-first and after-last choice (S5.2), shared by the inspector sections.

import { behaviourOf, type Key } from "@renderly/core";
import type { KeyBehaviour, KeyframeState } from "@renderly/ui/react";

/**
 * The behaviour shown for a property (from `keys`, the first keyed clip's list) and a change that
 * sets one side on the clips in `keyed`; nothing when no clip is animated.
 */
export function behaviourState(
  keyed: readonly string[],
  keys: readonly Key[] | undefined,
  apply: (keyed: string[], change: { before?: KeyBehaviour; after?: KeyBehaviour }) => void,
): KeyframeState["behaviour"] {
  if (keyed.length === 0 || !keys?.length) return undefined;
  const { before, after } = behaviourOf(keys);
  return {
    before,
    after,
    onChange: (side, behaviour) => apply([...keyed], { [side]: behaviour }),
  };
}
