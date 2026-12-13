// Which person masks a frame needs and where they come from (S11.1, S11.2, decision 0059): the one
// place the renderer and the exporter both use, so a frame at rest and an exported one are drawn
// with the same masks.
//
// A mask belongs to the source frame a layer's picture was made from: its media item and the
// frame's start in the file. What is drawn decides what is needed, so two effects (or a cut-out
// and an effect) on one clip, and two clips of the same footage, ask for the same mask.

import {
  FLICKS_PER_SECOND,
  type DecodedFrame,
  type Flicks,
  type FrameInput,
} from "@renderly/media";
import { everyDraw, type Compositor, type LayerDraw } from "./compositor";
import { fitUvScale, type Size } from "./layout";
import type { InputClient, InputNeed } from "./input-client";
import type { PersonPicture } from "./person-matte";
import { runIdAt, shownTime, sourceTime, type Run, type Timeline } from "./timeline";

/** What a layer's picture is of. */
export interface Pictured {
  media: string;
  /** The frame's start in the file. */
  time: Flicks;
  /** The share of the footage it shows per axis (PersonPicture). */
  crop: readonly [number, number];
}

/** The start in the file of a frame decoded for `run` (from the footage or a quick copy of it). */
export const fileStart = (run: Run, frame: Pick<DecodedFrame, "time" | "duration">): Flicks =>
  run.reverse === undefined ? frame.time : run.reverse - (frame.time + frame.duration);

/**
 * What a picture of `frame` drawn for `run` into a target of `target`'s shape is of; null for a
 * source that is no media item. `footage` is the file's upright size.
 */
export function pictured(
  run: Run,
  frame: Pick<DecodedFrame, "time" | "duration">,
  footage: Size,
  target: Size,
): Pictured | null {
  if (run.media === undefined) return null;
  const [x, y] = fitUvScale(footage, target, run.transform.fit);
  return {
    media: run.media,
    time: fileStart(run, frame),
    crop: [Math.min(1, x), Math.min(1, y)],
  };
}

const PERSON: FrameInput = "personMask";

/** The masks `draws` read, by layer, for the pictures the layers show. */
export function personNeeds(
  compositor: Pick<Compositor, "inputsOf">,
  draws: readonly LayerDraw[],
  pictures: ReadonlyMap<number, Pictured>,
): Map<number, InputNeed> {
  const needs = new Map<number, InputNeed>();
  for (const draw of everyDraw(draws)) {
    const picture = pictures.get(draw.layer);
    // An image clip (decision 0064) or a generator (S12.1) is not decoded footage: there is no mask for it, and the
    // layer's last footage must not lend it one.
    if (!picture || draw.sticker || draw.generator || draw.shape || needs.has(draw.layer)) continue;
    if (!compositor.inputsOf(draw.transform).includes(PERSON)) continue;
    needs.set(draw.layer, { input: PERSON, media: picture.media, time: picture.time });
  }
  return needs;
}

/** How far ahead masks are asked for, and how far apart the times looked at are. */
const AHEAD: Flicks = 2 * FLICKS_PER_SECOND;
const AHEAD_STEP: Flicks = FLICKS_PER_SECOND / 4;

/**
 * The masks the next two seconds after `t` will read, soonest first. `also` names layers whose
 * clip at `t` needs masks for another reason than its own settings (a hovered effect).
 */
export function personNeedsAhead(
  compositor: Pick<Compositor, "inputsOf">,
  timeline: Timeline,
  t: Flicks,
  also: ReadonlySet<number> = new Set(),
): InputNeed[] {
  const needs: InputNeed[] = [];
  const known = new Map<number, boolean>();
  for (let at = t + AHEAD_STEP; at <= t + AHEAD; at += AHEAD_STEP)
    timeline.layers.forEach(({ layer }, i) => {
      const id = runIdAt(timeline, i, at);
      const run = timeline.runs[id];
      if (!run?.media) return;
      let wants = known.get(id);
      if (wants === undefined) {
        wants =
          compositor.inputsOf(run.transform).includes(PERSON) ||
          (also.has(layer) && runIdAt(timeline, i, t) === id);
        known.set(id, wants);
      }
      if (!wants) return;
      const s = sourceTime(run, shownTime(run, at));
      needs.push({
        input: PERSON,
        media: run.media,
        time: Math.max(0, run.reverse === undefined ? s : run.reverse - s),
      });
    });
  return needs;
}

/** What became of a frame's masks: how many were the frame's own, late, or not to be had. */
export interface PersonState {
  exact: number;
  waiting: number;
  /** Why masks cannot be had, each once. */
  unavailable: string[];
}

/** Gives the compositor the masks `needs` names, as far as they are here. */
export function givePersons(
  compositor: Pick<Compositor, "setPersons">,
  client: InputClient | null,
  needs: ReadonlyMap<number, InputNeed>,
  pictures: ReadonlyMap<number, Pictured>,
): PersonState {
  const persons = new Map<number, PersonPicture>();
  const state: PersonState = { exact: 0, waiting: 0, unavailable: [] };
  for (const [layer, need] of needs) {
    const found = client?.find(need) ?? {
      state: "unavailable" as const,
      reason: "There is no input service",
    };
    if (found.state === "unavailable") {
      if (!state.unavailable.includes(found.reason)) state.unavailable.push(found.reason);
      continue;
    }
    state[found.state]++;
    if (found.mask)
      persons.set(layer, { mask: found.mask, crop: pictures.get(layer)?.crop ?? [1, 1] });
  }
  compositor.setPersons(persons);
  return state;
}
