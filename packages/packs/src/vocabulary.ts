// The shared parameter vocabulary (spec §7.2). A parameter whose key is listed here gets its label
// from the catalogue below, so it is translated for free and means the same thing in every pack.
// Any other key is a custom key and must carry an inline `label`.
//
// The catalogue is keyed by locale. English is complete; a translation adds a locale with any
// subset of the keys and falls back to English for the rest.

import type { ParamType } from "./params";

export const VOCABULARY = {
  intensity: { types: ["range"] },
  amount: { types: ["range"] },
  mix: { types: ["range"] },
  opacity: { types: ["range"] },
  speed: { types: ["range"] },
  size: { types: ["range"] },
  scale: { types: ["range"] },
  radius: { types: ["range"] },
  length: { types: ["range"] },
  thickness: { types: ["range"] },
  blur: { types: ["range"] },
  softness: { types: ["range"] },
  feather: { types: ["range"] },
  sharpness: { types: ["range"] },
  detail: { types: ["range"] },
  threshold: { types: ["range"] },
  brightness: { types: ["range"] },
  contrast: { types: ["range"] },
  saturation: { types: ["range"] },
  hue: { types: ["range", "angle"] },
  glow: { types: ["range"] },
  grain: { types: ["range"] },
  noise: { types: ["range"] },
  distortion: { types: ["range"] },
  frequency: { types: ["range"] },
  amplitude: { types: ["range"] },
  density: { types: ["range"] },
  count: { types: ["range"] },
  spread: { types: ["range"] },
  offset: { types: ["range", "point"] },
  variation: { types: ["range"] },
  angle: { types: ["angle"] },
  rotation: { types: ["angle"] },
  direction: { types: ["angle", "select"] },
  color: { types: ["color"] },
  secondaryColor: { types: ["color"] },
  tint: { types: ["color", "range"] },
  center: { types: ["point"] },
  position: { types: ["point"] },
  mode: { types: ["select"] },
  invert: { types: ["toggle"] },
  curve: { types: ["curve"] },
  gradient: { types: ["gradient"] },
  image: { types: ["image"] },
} as const satisfies Record<string, { types: readonly ParamType[] }>;

export type VocabularyKey = keyof typeof VOCABULARY;

export function isVocabularyKey(key: string): key is VocabularyKey {
  return Object.hasOwn(VOCABULARY, key);
}

/** The parameter types a vocabulary key may have. */
export function vocabularyTypes(key: VocabularyKey): readonly ParamType[] {
  return VOCABULARY[key].types;
}

const EN: Record<VocabularyKey, string> = {
  intensity: "Intensity",
  amount: "Amount",
  mix: "Mix",
  opacity: "Opacity",
  speed: "Speed",
  size: "Size",
  scale: "Scale",
  radius: "Radius",
  length: "Length",
  thickness: "Thickness",
  blur: "Blur",
  softness: "Softness",
  feather: "Feather",
  sharpness: "Sharpness",
  detail: "Detail",
  threshold: "Threshold",
  brightness: "Brightness",
  contrast: "Contrast",
  saturation: "Saturation",
  hue: "Hue",
  glow: "Glow",
  grain: "Grain",
  noise: "Noise",
  distortion: "Distortion",
  frequency: "Frequency",
  amplitude: "Amplitude",
  density: "Density",
  count: "Count",
  spread: "Spread",
  offset: "Offset",
  variation: "Variation",
  angle: "Angle",
  rotation: "Rotation",
  direction: "Direction",
  color: "Colour",
  secondaryColor: "Second colour",
  tint: "Tint",
  center: "Centre",
  position: "Position",
  mode: "Mode",
  invert: "Invert",
  curve: "Curve",
  gradient: "Gradient",
  image: "Image",
};

/** Labels by locale. Add a locale here with any subset of the keys. */
export const PARAMETER_LABELS: Readonly<Record<string, Partial<Record<VocabularyKey, string>>>> = {
  en: EN,
};

/**
 * The label to show for a parameter: the inline label if it has one (its `labels[locale]`
 * first), else the vocabulary label in the locale, else English. Locales match by language
 * too: "de-AT" falls back to "de".
 */
export function parameterLabel(
  param: {
    key: string;
    label?: string | undefined;
    labels?: Readonly<Record<string, string>> | undefined;
  },
  locale = "en",
): string {
  const language = locale.split("-")[0] ?? locale;
  const inline = param.labels?.[locale] ?? param.labels?.[language];
  if (inline !== undefined) return inline;
  if (param.label !== undefined) return param.label;
  if (isVocabularyKey(param.key)) {
    return (
      PARAMETER_LABELS[locale]?.[param.key] ??
      PARAMETER_LABELS[language]?.[param.key] ??
      EN[param.key]
    );
  }
  return param.key;
}
