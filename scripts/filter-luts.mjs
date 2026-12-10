// The looks of the app's own filter pack (packs/builtin/filters), worked out from colour math
// written here: white balance as channel gains in linear light, a film-like tone curve, saturation
// and vibrance about Rec. 709 luma, split toning by luma and a channel mix for black and white.
// Nothing is taken from anyone else's LUTs, presets or products. `scripts/make-filter-luts.mjs`
// writes each look as a 25-point `.cube` table (display values in, display values out), and
// `filter-luts.test.mjs` checks the committed files are what this module makes.

export const SIZE = 25;

const clamp01 = (x) => Math.min(1, Math.max(0, x));
const smoothstep = (a, b, x) => {
  const t = clamp01((x - a) / (b - a));
  return t * t * (3 - 2 * t);
};

/** sRGB transfer function (IEC 61966-2-1): display value to linear light and back. */
export const toLinear = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
export const toDisplay = (v) =>
  v <= 0.0031308 ? v * 12.92 : 1.055 * Math.max(0, v) ** (1 / 2.4) - 0.055;

/** Rec. 709 luma weights, applied to display values (as the app's saturation control is). */
export const luma = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;

/**
 * A film-like tone curve on display values: a logistic S about `pivot` with slope `contrast`
 * (0 is a straight line), rescaled so 0 maps to `black` and 1 to `white`. Strictly increasing for
 * any contrast >= 0, so no two input levels swap.
 */
export function toneCurve(x, { contrast = 0, pivot = 0.5, black = 0, white = 1 } = {}) {
  let y = x;
  if (contrast > 0) {
    const k = contrast * 10;
    const s = (v) => 1 / (1 + Math.exp(-k * (v - pivot)));
    const s0 = s(0);
    y = (s(x) - s0) / (s(1) - s0);
  }
  return black + (white - black) * y;
}

/**
 * One look applied to one display colour. Steps, in order: white balance and exposure in linear
 * light; black and white mix (if any); tone curve; saturation and vibrance; split toning; clamp.
 */
export function applyLook(look, rgb) {
  // White balance and exposure: channel gains in linear light, normalised so the gains' luma is 1
  // (white balance alone does not brighten or darken a neutral grey much).
  const [gr, gg, gb] = look.balance ?? [1, 1, 1];
  const norm = 0.2126 * gr + 0.7152 * gg + 0.0722 * gb;
  const exposure = 2 ** (look.exposure ?? 0);
  let lin = rgb.map(toLinear);
  lin = [lin[0] * (gr / norm), lin[1] * (gg / norm), lin[2] * (gb / norm)].map((v) => v * exposure);
  // When the gains can push a channel past white, highlights roll off above 0.8 rather than clip.
  if (Math.max(gr, gg, gb) * (exposure / norm) > 1)
    lin = lin.map((v) => (v <= 0.8 ? v : 0.8 + 0.2 * Math.tanh((v - 0.8) / 0.2)));
  let c = lin.map(toDisplay);

  // Black and white: a channel mix in linear light (like a coloured filter on the lens).
  if (look.mono) {
    const [mr, mg, mb] = look.mono;
    const y = toDisplay(Math.max(0, mr * lin[0] + mg * lin[1] + mb * lin[2]));
    c = [y, y, y];
  }

  c = c.map((v) => toneCurve(clamp01(v), look.curve));

  // Saturation (all colours alike) and vibrance (muted colours more than saturated ones).
  const y = luma(c);
  const chroma = Math.max(...c) - Math.min(...c);
  const sat = (look.saturation ?? 1) * (1 + (look.vibrance ?? 0) * (1 - clamp01(chroma * 1.6)));
  c = c.map((v) => y + (v - y) * sat);

  // Split toning: shadows and highlights pushed toward a tint, weighted by luma, keeping luma.
  const tone = (tint, amount, weight) => {
    if (!tint || !amount) return;
    const t = tint.map((v) => v - luma(tint));
    c = c.map((v, i) => v + t[i] * amount * weight);
  };
  const yy = luma(c);
  tone(look.shadows?.tint, look.shadows?.amount, 1 - smoothstep(0.05, 0.55, yy));
  tone(look.highlights?.tint, look.highlights?.amount, smoothstep(0.45, 0.95, yy));

  return c.map(clamp01);
}

/**
 * The looks. Plain names; each a small set of numbers. `intensity` is where a new use starts.
 */
export const LOOKS = [
  {
    id: "golden-hour",
    name: "Golden Hour",
    description:
      "Warm, low sun: amber light, gentle contrast and highlights that glow rather than clip.",
    category: "warm",
    intensity: 0.85,
    look: {
      balance: [1.18, 1.0, 0.78],
      exposure: 0.1,
      curve: { contrast: 0.35, black: 0.02, white: 0.99 },
      saturation: 1.05,
      vibrance: 0.15,
      highlights: { tint: [1.0, 0.78, 0.45], amount: 0.12 },
    },
  },
  {
    id: "overcast",
    name: "Overcast",
    description: "Cool, soft daylight: a blue cast, lifted shadows and quiet colour.",
    category: "cool",
    intensity: 0.85,
    look: {
      balance: [0.88, 1.0, 1.16],
      curve: { contrast: 0.15, black: 0.05, white: 0.96 },
      saturation: 0.8,
      shadows: { tint: [0.45, 0.6, 0.8], amount: 0.06 },
    },
  },
  {
    id: "slide-film",
    name: "Slide Film",
    description:
      "Rich colour and deep blacks, like reversal film: strong contrast, saturated skies and leaves.",
    category: "film",
    intensity: 0.8,
    look: {
      balance: [1.02, 1.0, 0.98],
      curve: { contrast: 0.75, pivot: 0.48, black: 0, white: 1 },
      saturation: 1.15,
      vibrance: 0.25,
      shadows: { tint: [0.35, 0.45, 0.7], amount: 0.05 },
    },
  },
  {
    id: "bleach-bypass",
    name: "Bleach Bypass",
    description: "Silvery and hard: most of the colour drained, contrast raised, a metallic sheen.",
    category: "film",
    intensity: 0.8,
    look: {
      curve: { contrast: 0.8, pivot: 0.5, black: 0.01, white: 0.98 },
      saturation: 0.45,
      highlights: { tint: [0.9, 0.95, 1.0], amount: 0.05 },
    },
  },
  {
    id: "dusk",
    name: "Dusk",
    description:
      "Blue-violet shadows under amber highlights, the colours of the hour after sunset.",
    category: "creative",
    intensity: 0.8,
    look: {
      balance: [0.97, 0.97, 1.05],
      curve: { contrast: 0.35, black: 0.02, white: 0.98 },
      saturation: 0.95,
      shadows: { tint: [0.45, 0.35, 0.9], amount: 0.28 },
      highlights: { tint: [1.0, 0.7, 0.4], amount: 0.22 },
    },
  },
  {
    id: "black-and-white",
    name: "Black and White",
    description:
      "Black and white with a red filter's response: darker skies, bright skin, firm contrast.",
    category: "black-and-white",
    intensity: 1,
    look: {
      mono: [0.55, 0.38, 0.07],
      curve: { contrast: 0.55, black: 0.01, white: 0.99 },
    },
  },
  {
    id: "pastel",
    name: "Pastel",
    description:
      "Soft and airy: low contrast, raised blacks, light colour with a faint rose and mint tint.",
    category: "creative",
    intensity: 0.85,
    look: {
      exposure: 0.15,
      curve: { contrast: 0.05, black: 0.1, white: 0.97 },
      saturation: 0.7,
      shadows: { tint: [0.55, 0.85, 0.75], amount: 0.06 },
      highlights: { tint: [1.0, 0.8, 0.85], amount: 0.07 },
    },
  },
  {
    id: "moonlight",
    name: "Moonlight",
    description:
      "Day for night: darker, cooler and quieter, with blue shadows and soft highlights.",
    category: "cool",
    intensity: 0.9,
    look: {
      balance: [0.72, 0.95, 1.4],
      exposure: -1.2,
      curve: { contrast: 0.3, black: 0.01, white: 0.82 },
      saturation: 0.55,
      shadows: { tint: [0.3, 0.45, 0.85], amount: 0.12 },
    },
  },
];

const fmt = (v) => v.toFixed(4);

/** The look as `.cube` text: SIZE³ rows, red changing fastest. 25 points with four decimals keep a table near 330 KB; against the exact look the trilinear error is at most about 3 steps of 255 (in clipped corners), 2 at 33 points. */
export function cubeText(entry, size = SIZE) {
  const lines = [
    `TITLE "${entry.name}"`,
    `# Renderly built-in filter, made by scripts/make-filter-luts.mjs. Apache-2.0.`,
    `LUT_3D_SIZE ${size}`,
    "DOMAIN_MIN 0 0 0",
    "DOMAIN_MAX 1 1 1",
  ];
  for (let b = 0; b < size; b++)
    for (let g = 0; g < size; g++)
      for (let r = 0; r < size; r++) {
        const out = applyLook(entry.look, [r / (size - 1), g / (size - 1), b / (size - 1)]);
        lines.push(out.map(fmt).join(" "));
      }
  return lines.join("\n") + "\n";
}

/** The item file of a look. */
export function filterJson(entry) {
  // Laid out as Prettier lays it out (short arrays on one line), so the format check passes.
  const json = JSON.stringify(
    {
      id: entry.id,
      name: entry.name,
      description: entry.description,
      category: entry.category,
      tags: ["look", "colour", entry.category],
      lut: `${entry.id}.cube`,
      intensity: entry.intensity,
    },
    null,
    2,
  );
  return `${json.replace(/\[\n\s*([^\]]*?)\n\s*\]/g, (_, list) => `[${list.split(/,\n\s*/).join(", ")}]`)}\n`;
}

/** pack.json of the filter pack. */
export function packJson() {
  return (
    JSON.stringify(
      {
        format: "renderly-pack",
        formatVersion: 1,
        id: "builtin.filters",
        version: "1.0.0",
        name: "Filters",
        description:
          "The colour looks that ship with Renderly: warm, cool, film, black and white and creative.",
        author: { name: "Renderly contributors" },
        license: "Apache-2.0",
        items: LOOKS.map((l) => ({ type: "filter", path: `filters/${l.id}/filter.json` })),
      },
      null,
      2,
    ) + "\n"
  );
}

/** Every file of the pack, by its path inside packs/builtin/filters. */
export function packFiles() {
  const files = { "pack.json": packJson() };
  for (const entry of LOOKS) {
    files[`filters/${entry.id}/filter.json`] = filterJson(entry);
    files[`filters/${entry.id}/${entry.id}.cube`] = cubeText(entry);
  }
  return files;
}
