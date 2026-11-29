// Writes docs/packs/examples/teal-orange/filters/teal-orange/teal-orange.cube: a size 9 LUT that
// pushes shadows towards teal and highlights towards orange, by its own simple formula.
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const size = 9;
const out = [
  'TITLE "Teal and Orange (example)"',
  `LUT_3D_SIZE ${size}`,
  "DOMAIN_MIN 0 0 0",
  "DOMAIN_MAX 1 1 1",
];
const clamp = (x) => Math.min(1, Math.max(0, x));
// .cube order: red changes fastest, then green, then blue.
for (let b = 0; b < size; b++)
  for (let g = 0; g < size; g++)
    for (let r = 0; r < size; r++) {
      const c = [r, g, b].map((v) => v / (size - 1));
      const l = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
      const shadow = (1 - l) ** 2;
      const light = l ** 2;
      const shifted = [
        c[0] - 0.05 * shadow + 0.06 * light,
        c[1] + 0.02 * shadow + 0.01 * light,
        c[2] + 0.06 * shadow - 0.06 * light,
      ];
      out.push(shifted.map((v) => clamp(v).toFixed(6)).join(" "));
    }
const file = join(
  import.meta.dirname,
  "..",
  "..",
  "..",
  "docs",
  "packs",
  "examples",
  "teal-orange",
  "filters",
  "teal-orange",
  "teal-orange.cube",
);
writeFileSync(file, `${out.join("\n")}\n`);
