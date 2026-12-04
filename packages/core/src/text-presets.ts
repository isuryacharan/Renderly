// Text style presets (S4.3): plain data, applied to whole texts through `text.setStyle` (one undo
// step). Each is a style patch over the default style; a test checks every one is a valid patch.

import type { StylePatchValue } from "./text-schema";

export interface TextStylePreset {
  id: string;
  name: string;
  style: StylePatchValue;
}

export const TEXT_STYLE_PRESETS: readonly TextStylePreset[] = [
  {
    id: "plain",
    name: "Plain",
    style: {
      font: { weight: 400, italic: false },
      fill: { kind: "solid", color: "#ffffff" },
      strokes: [],
      shadow: { enabled: false },
      glow: { enabled: false },
      box: { enabled: false },
    },
  },
  {
    id: "title",
    name: "Title",
    style: {
      font: { weight: 800 },
      size: 140,
      letterSpacing: -0.02,
      fill: { kind: "solid", color: "#ffffff" },
      shadow: { enabled: true, color: "#00000099", offset: [0, 6], blur: 18 },
    },
  },
  {
    id: "outline",
    name: "Outline",
    style: {
      font: { weight: 700 },
      fill: { kind: "solid", color: "#ffffff" },
      strokes: [{ color: "#000000", width: 8, join: "round", position: "outside" }],
    },
  },
  {
    id: "double-outline",
    name: "Double outline",
    style: {
      font: { weight: 800 },
      fill: { kind: "solid", color: "#ffd23f" },
      strokes: [
        { color: "#000000", width: 18, join: "round", position: "outside" },
        { color: "#ffffff", width: 8, join: "round", position: "outside" },
      ],
    },
  },
  {
    id: "lower-third",
    name: "Lower third",
    style: {
      font: { weight: 600 },
      size: 56,
      align: "left",
      fill: { kind: "solid", color: "#ffffff" },
      box: { enabled: true, color: "#111111d9", padding: [28, 14], radius: 6, extent: "block" },
    },
  },
  {
    id: "caption",
    name: "Caption",
    style: {
      font: { weight: 600 },
      size: 64,
      fill: { kind: "solid", color: "#ffffff" },
      box: { enabled: true, color: "#000000b3", padding: [16, 8], radius: 8, extent: "line" },
    },
  },
  {
    id: "neon",
    name: "Neon",
    style: {
      font: { weight: 500 },
      fill: { kind: "solid", color: "#fff6fb" },
      glow: { enabled: true, color: "#ff3fa4", radius: 28, strength: 0.9 },
    },
  },
  {
    id: "sunset-gradient",
    name: "Sunset gradient",
    style: {
      font: { weight: 900 },
      fill: {
        kind: "linear",
        angle: 90,
        stops: [
          { at: 0, color: "#ffb347" },
          { at: 1, color: "#ff3f6c" },
        ],
      },
    },
  },
];
