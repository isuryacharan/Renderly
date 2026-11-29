// "Update this clip" (S3.5): moving an effect to a newer version of its pack. Installing a newer
// version never changes a clip (clips stay pinned); updating one is explicit, and its stored
// values carry over by parameter key: a value (or every key of an animated one) whose type still
// fits the new declaration is kept, anything else goes back to the new default (left out, as a
// parameter never changed is). Parameters the new version no longer has are dropped.

import { ANIMATABLE_TYPES, paramValueSchema, type Param } from "./params";

/** A stored keyframe, as far as the mapping cares: its value (time and easing are kept as is). */
export interface StoredKey {
  v: unknown;
}

export interface StoredEffectValues {
  params: Readonly<Record<string, unknown>>;
  keys?: Readonly<Record<string, readonly StoredKey[]>> | undefined;
}

export interface MappedEffectValues<K extends StoredKey = StoredKey> {
  params: Record<string, unknown>;
  keys: Record<string, K[]>;
  /** Keys whose stored value (or keys) carried over. */
  kept: string[];
  /** Keys whose stored value no longer fits: they take the new default. */
  reset: string[];
  /** Stored keys the new version does not declare. */
  dropped: string[];
}

const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** Maps an effect's stored values onto the parameters of another version of its item. */
export function mapEffectValues<K extends StoredKey>(
  next: readonly Param[],
  stored: StoredEffectValues & { keys?: Readonly<Record<string, readonly K[]>> | undefined },
): MappedEffectValues<K> {
  const params: Record<string, unknown> = {};
  const keys: Record<string, K[]> = {};
  const kept: string[] = [];
  const reset: string[] = [];
  const declared = new Set(next.map((p) => p.key));
  for (const param of next) {
    const schema = paramValueSchema(param);
    const fits = (value: unknown) => schema.safeParse(value).success;
    const value = stored.params[param.key];
    const animated = stored.keys?.[param.key] ?? [];
    let had = false;
    let lost = false;
    if (value !== undefined) {
      had = true;
      if (fits(value)) params[param.key] = copy(value);
      else lost = true;
    }
    if (animated.length > 0) {
      had = true;
      if (ANIMATABLE_TYPES.includes(param.type) && animated.every((k) => fits(k.v)))
        keys[param.key] = copy([...animated]);
      else lost = true;
    }
    if (lost) reset.push(param.key);
    else if (had) kept.push(param.key);
  }
  const dropped = [
    ...new Set([...Object.keys(stored.params), ...Object.keys(stored.keys ?? {})]),
  ].filter((key) => !declared.has(key));
  return { params, keys, kept, reset, dropped };
}
