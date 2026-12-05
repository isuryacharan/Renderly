// The text animations the inspector offers without a pack (S4.5): a few animators per slot,
// stored inline on the clip (`text.setAnimation` with `animators`). The starter pack
// `builtin.text` adds more as pack items. A test checks each one against the core's schema.

import { Animator, type AnimatorValue, type TextAnimationSlot } from "@renderly/core";

export interface InlineTextAnimation {
  id: string;
  /** Key of its name in the message catalogue. */
  name:
    | "text.anim.fade"
    | "text.anim.rise"
    | "text.anim.pop"
    | "text.anim.typewriter"
    | "text.anim.sink"
    | "text.anim.wave"
    | "text.anim.pulse";
  slot: TextAnimationSlot;
  /** Seconds: how long it runs, or one cycle of a loop. */
  seconds: number;
  animators: AnimatorValue[];
}

const animator = (value: unknown) => Animator.parse(value);

export const INLINE_TEXT_ANIMATIONS: readonly InlineTextAnimation[] = [
  {
    id: "fade-in",
    name: "text.anim.fade",
    slot: "in",
    seconds: 0.5,
    animators: [
      animator({
        unit: "all",
        properties: {
          opacity: [
            { t: 0, v: 0, ease: "easeOut" },
            { t: 1, v: 1 },
          ],
        },
      }),
    ],
  },
  {
    id: "rise-in",
    name: "text.anim.rise",
    slot: "in",
    seconds: 0.8,
    animators: [
      animator({
        unit: "word",
        spread: 0.5,
        properties: {
          position: [
            { t: 0, v: [0, 0.6], ease: "easeOut" },
            { t: 1, v: [0, 0] },
          ],
          opacity: [
            { t: 0, v: 0, ease: "easeOut" },
            { t: 1, v: 1 },
          ],
        },
      }),
    ],
  },
  {
    id: "pop-in",
    name: "text.anim.pop",
    slot: "in",
    seconds: 0.6,
    animators: [
      animator({
        unit: "character",
        spread: 0.6,
        properties: {
          scale: [
            { t: 0, v: 0, ease: "easeOut" },
            { t: 0.7, v: 1.15, ease: "easeInOut" },
            { t: 1, v: 1 },
          ],
          opacity: [
            { t: 0, v: 0 },
            { t: 0.3, v: 1 },
          ],
        },
      }),
    ],
  },
  {
    id: "typewriter-in",
    name: "text.anim.typewriter",
    slot: "in",
    seconds: 1,
    animators: [
      animator({
        unit: "character",
        spread: 1,
        properties: {
          opacity: [
            { t: 0, v: 0, ease: "hold" },
            { t: 0.5, v: 1 },
          ],
        },
      }),
    ],
  },
  {
    id: "fade-out",
    name: "text.anim.fade",
    slot: "out",
    seconds: 0.5,
    animators: [
      animator({
        unit: "all",
        properties: {
          opacity: [
            { t: 0, v: 1, ease: "easeIn" },
            { t: 1, v: 0 },
          ],
        },
      }),
    ],
  },
  {
    id: "sink-out",
    name: "text.anim.sink",
    slot: "out",
    seconds: 0.8,
    animators: [
      animator({
        unit: "word",
        spread: 0.5,
        properties: {
          position: [
            { t: 0, v: [0, 0], ease: "easeIn" },
            { t: 1, v: [0, 0.6] },
          ],
          opacity: [
            { t: 0, v: 1, ease: "easeIn" },
            { t: 1, v: 0 },
          ],
        },
      }),
    ],
  },
  {
    id: "wave-loop",
    name: "text.anim.wave",
    slot: "loop",
    seconds: 1,
    animators: [
      animator({
        unit: "character",
        spread: 0.5,
        properties: {
          position: [
            { t: 0, v: [0, 0], ease: "easeInOut" },
            { t: 0.5, v: [0, -0.15], ease: "easeInOut" },
            { t: 1, v: [0, 0] },
          ],
        },
      }),
    ],
  },
  {
    id: "pulse-loop",
    name: "text.anim.pulse",
    slot: "loop",
    seconds: 1,
    animators: [
      animator({
        unit: "all",
        properties: {
          scale: [
            { t: 0, v: 1, ease: "easeInOut" },
            { t: 0.5, v: 1.06, ease: "easeInOut" },
            { t: 1, v: 1 },
          ],
        },
      }),
    ],
  },
];
