// The JSON Schemas in docs/packs/schema/ are generated from the Zod schemas. This test fails when a
// committed file is out of date; `pnpm --filter @renderly/packs build:schema` rewrites them.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "./zod";
import {
  adjustmentSchema,
  animationSchema,
  captionStyleSchema,
  curveSchema,
  effectSchema,
  filterSchema,
  FORMAT_VERSION,
  generatorSchema,
  packSchema,
  stickerSchema,
  textAnimationSchema,
  transitionSchema,
} from "./index";

const folder = join(import.meta.dirname, "..", "..", "..", "docs", "packs", "schema");

const SCHEMAS = {
  pack: { schema: packSchema, title: "Renderly pack manifest (pack.json)" },
  effect: { schema: effectSchema, title: "Renderly pack effect item" },
  transition: { schema: transitionSchema, title: "Renderly pack transition item" },
  filter: { schema: filterSchema, title: "Renderly pack filter item" },
  animation: { schema: animationSchema, title: "Renderly pack animation preset item" },
  curve: { schema: curveSchema, title: "Renderly pack curve preset item" },
  sticker: { schema: stickerSchema, title: "Renderly pack sticker item" },
  adjustment: { schema: adjustmentSchema, title: "Renderly pack adjustment preset item" },
  textAnimation: { schema: textAnimationSchema, title: "Renderly pack text animation item" },
  captionStyle: { schema: captionStyleSchema, title: "Renderly pack caption style item" },
  generator: { schema: generatorSchema, title: "Renderly pack generator item" },
};

function generate(name: keyof typeof SCHEMAS): string {
  const { schema, title } = SCHEMAS[name];
  const document = {
    $id: `https://renderly.dev/schema/packs/${name}.v${FORMAT_VERSION}.schema.json`,
    title: `${title}, format version ${FORMAT_VERSION}`,
    description:
      "Generated from packages/packs/src/manifest.ts; do not edit. Rules that involve other fields or " +
      "files (passes and targets, expressions, shader text, files that must exist) are checked by the validator, " +
      "not by this schema. See docs/packs/format.md.",
    ...z.toJSONSchema(schema, { io: "input", unrepresentable: "any" }),
  };
  return `${JSON.stringify(document, null, 2)}\n`;
}

describe("generated pack JSON Schemas", () => {
  it.each(Object.keys(SCHEMAS) as (keyof typeof SCHEMAS)[])(
    "%s is up to date in docs/packs/schema/",
    (name) => {
      const file = join(folder, `${name}.v${FORMAT_VERSION}.schema.json`);
      const fresh = generate(name);
      if (process.env["UPDATE_SCHEMA"]) writeFileSync(file, fresh);
      let committed = "";
      try {
        committed = readFileSync(file, "utf8");
      } catch {
        // missing: fails below
      }
      expect(committed, "Run `pnpm --filter @renderly/packs build:schema`").toBe(fresh);
    },
  );
});
