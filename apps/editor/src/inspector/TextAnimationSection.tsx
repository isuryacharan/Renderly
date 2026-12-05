// A text clip's in, out and loop animations (S4.5) in the inspector's Animation tab: for each slot,
// a choice of the app's inline animations and the `textAnimation` items of installed packs, and
// how long it runs (one cycle, for a loop). Each change is one `text.setAnimation` (one undo
// step); a duration drag is one gesture.

import {
  effectItemKey,
  FLICKS_PER_SECOND,
  sameStyle,
  TEXT_ANIMATION_SLOTS,
  type Clip,
  type Gesture,
  type ProjectStore,
  type TextAnimationSlot,
  type TextAnimationUseValue,
} from "@renderly/core";
import { PropertyChoice, PropertyRow, PropertySection, Select, useToast } from "@renderly/ui/react";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { useActions } from "../actions/react";
import { t } from "../i18n";
import { itemLibrary } from "../items/library";
import { INLINE_TEXT_ANIMATIONS } from "./text-animations";

const SLOT_LABELS: Record<TextAnimationSlot, string> = {
  in: t("text.anim.in"),
  out: t("text.anim.out"),
  loop: t("text.anim.loop"),
};
const DURATION_LABELS: Record<TextAnimationSlot, string> = {
  in: t("text.anim.inDuration"),
  out: t("text.anim.outDuration"),
  loop: t("text.anim.loopDuration"),
};

const slotOf = (clip: Clip, slot: TextAnimationSlot) =>
  (
    clip.components.find((c) => (c as { type: string }).type === "textAnimation") as
      Partial<Record<TextAnimationSlot, TextAnimationUseValue>> | undefined
  )?.[slot];

/** Which choice a slot's animation is: "", "inline:<id>", "pack:<key>", or "custom". */
function choiceOf(use: TextAnimationUseValue | undefined, slot: TextAnimationSlot): string {
  if (!use) return "";
  if (use.pack !== undefined && use.item !== undefined && use.version !== undefined)
    return `pack:${effectItemKey({ pack: use.pack, item: use.item, version: use.version })}`;
  const inline = INLINE_TEXT_ANIMATIONS.find(
    (a) => a.slot === slot && sameStyle(a.animators, use.animators),
  );
  return inline ? `inline:${inline.id}` : "custom";
}

export function TextAnimationSection({
  store,
  clips,
  readOnly,
}: {
  store: ProjectStore;
  clips: Clip[];
  readOnly: boolean;
}) {
  const toast = useToast();
  useSyncExternalStore(
    (listener) => itemLibrary.subscribe(listener),
    () => itemLibrary.revision,
  );
  // Text animations from packs (the starter pack and any installed one) load with the tab.
  useEffect(() => void itemLibrary.loadKinds(["textAnimation"]), []);
  const gesture = useRef<Gesture | null>(null);
  const actions = useActions();
  // The option the hover preview was asked for last (a pack loads first: a later one wins).
  const hovering = useRef<string | null>(null);
  // Leaving the inspector (another selection, another tab) ends a hover preview.
  useEffect(() => () => actions.ctx.link?.previewTextAnimation(null), [actions]);
  const ids = clips.map((c) => c.id);
  const report = (result: { ok: boolean; error?: { message: string } }) => {
    if (!result.ok && result.error) toast(result.error.message, { kind: "danger" });
  };
  const set = (slot: TextAnimationSlot, animation: TextAnimationUseValue | null, hash?: string) =>
    report(
      store.dispatch({
        type: "text.setAnimation",
        payload: { clips: ids, slot, animation, ...(hash ? { hash } : {}) },
      }),
    );

  return (
    <PropertySection title={t("text.anim.section")}>
      {TEXT_ANIMATION_SLOTS.map((slot) => {
        const uses = clips.map((clip) => slotOf(clip, slot));
        const choices = uses.map((use) => choiceOf(use, slot));
        const choice = choices.every((c) => c === choices[0]) ? (choices[0] ?? "") : null;
        const durations = uses.map((use) => use?.duration ?? null);
        const duration =
          durations[0] != null && durations.every((d) => d === durations[0]) ? durations[0] : null;
        const first = uses[0];
        // S3.5: a pinned pack found nowhere draws the text without its animation; say why.
        const missing =
          first?.pack !== undefined
            ? actions.ctx.packs?.whyMissing(first.pack, first.version ?? "")
            : undefined;
        const packs = itemLibrary.textChoices(slot);
        const options = [
          { value: "", label: t("inspector.none") },
          ...INLINE_TEXT_ANIMATIONS.filter((a) => a.slot === slot).map((a) => ({
            value: `inline:${a.id}`,
            label: t(a.name),
          })),
          ...packs.map((entry) => ({
            value: `pack:${entry.key}`,
            label: entry.name,
            thumbnail: entry.thumbnail,
            preview: entry.preview,
          })),
          ...(choice === "custom" ? [{ value: "custom", label: t("inspector.custom") }] : []),
          // A pinned item the library does not list (its pack is missing): shown, not offered.
          ...(choice?.startsWith("pack:") && !packs.some((p) => `pack:${p.key}` === choice)
            ? [{ value: choice, label: choice.slice("pack:".length), disabled: true }]
            : []),
        ];
        const id = `inspector-text-anim-${slot}`;
        // A slot's use of a pack item, as it would be stored (its duration kept when it has one).
        const useOf = async (key: string) => {
          const entry = await itemLibrary.loadText(key);
          if (typeof entry === "string") return entry;
          const seconds = entry.def.duration ?? (slot === "loop" ? 1 : 0.5);
          return {
            entry,
            use: {
              duration: Math.round(seconds * FLICKS_PER_SECOND),
              pack: entry.pack,
              item: entry.def.id,
              version: entry.version,
            } satisfies TextAnimationUseValue,
          };
        };
        // The hover preview: the highlighted pack item on the first selected clip (no command).
        const highlight = (value: string | null) => {
          const link = actions.ctx.link;
          if (!link) return;
          hovering.current = value;
          const clip = ids[0];
          if (!value?.startsWith("pack:") || !clip) {
            if (link.previewingText?.slot === slot) link.previewTextAnimation(null);
            return;
          }
          void useOf(value.slice("pack:".length)).then((found) => {
            if (hovering.current !== value || typeof found === "string") return;
            const use = first?.duration ? { ...found.use, duration: first.duration } : found.use;
            link.previewTextAnimation({ clip, slot, use });
          });
        };
        const choose = (value: string) => {
          if (value === "custom") return;
          actions.ctx.link?.previewTextAnimation(null);
          if (value === "") return set(slot, null);
          if (value.startsWith("inline:")) {
            const inline = INLINE_TEXT_ANIMATIONS.find((a) => `inline:${a.id}` === value);
            if (!inline) return;
            return set(slot, {
              duration: Math.round(inline.seconds * FLICKS_PER_SECOND),
              animators: inline.animators,
            });
          }
          void useOf(value.slice("pack:".length)).then((found) => {
            if (typeof found === "string") return toast(found, { kind: "danger" });
            set(slot, found.use, found.entry.builtin ? undefined : found.entry.hash);
          });
        };
        const payload = (seconds: number) => ({
          clips: ids,
          slot,
          animation: first
            ? { ...first, duration: Math.max(1, Math.round(seconds * FLICKS_PER_SECOND)) }
            : null,
        });
        return (
          <div key={slot} className="inspector__group" role="group" aria-label={SLOT_LABELS[slot]}>
            <PropertyChoice label={SLOT_LABELS[slot]} id={id}>
              <Select
                id={id}
                size="sm"
                value={choice}
                placeholder={t("inspector.mixed")}
                disabled={readOnly}
                options={options}
                onChange={choose}
                onHighlight={highlight}
              />
            </PropertyChoice>
            {missing && first?.pack !== undefined && (
              <p className="inspector__note text-small" role="status">
                {t("text.anim.missing", {
                  pack: first.pack,
                  version: first.version ?? "",
                  reasons: missing.join("; "),
                })}
              </p>
            )}
            {first && (
              <PropertyRow
                label={DURATION_LABELS[slot]}
                value={duration === null ? null : duration / FLICKS_PER_SECOND}
                min={0.05}
                max={10}
                step={0.05}
                precision={2}
                unit="s"
                defaultValue={slot === "loop" ? 1 : 0.5}
                disabled={readOnly}
                onBegin={() => {
                  try {
                    gesture.current = store.beginGesture(
                      `inspector:text.animation.${slot}`,
                      "text.setAnimation",
                    );
                  } catch {
                    gesture.current = null;
                  }
                }}
                onPreview={(v) => void gesture.current?.preview(payload(v))}
                onCommit={(v) => {
                  const running = gesture.current;
                  gesture.current = null;
                  if (running) report(running.commit(payload(v)));
                  else report(store.dispatch({ type: "text.setAnimation", payload: payload(v) }));
                }}
                onCancel={() => {
                  gesture.current?.cancel();
                  gesture.current = null;
                }}
              />
            )}
          </div>
        );
      })}
    </PropertySection>
  );
}
