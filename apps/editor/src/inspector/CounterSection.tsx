// The Text tab's Counter section (S7.6): a text that shows a number, which keys or an expression
// move, instead of its words.

import {
  COUNTER_GROUPINGS,
  type Clip,
  type CounterGrouping,
  type ProjectStore,
} from "@renderly/core";
import { PropertyChoice, PropertyRow, PropertySection, Select } from "@renderly/ui/react";
import { useEffect, useId, useState } from "react";
import { useActions } from "../actions/react";
import { t } from "../i18n";
import { useComponentEditor, type Fields } from "./Inspector";

interface Counter extends Fields {
  value: number;
  decimals: number;
  prefix: string;
  suffix: string;
  grouping: CounterGrouping;
}

const GROUPINGS: Record<CounterGrouping, string> = {
  none: t("links.counter.grouping.none"),
  comma: t("links.counter.grouping.comma"),
  period: t("links.counter.grouping.period"),
  space: t("links.counter.grouping.space"),
};

const counts = (clip: Clip) =>
  clip.components.some((c) => (c as { type: string }).type === "counter");

export function CounterSection({
  store,
  clips,
  readOnly,
}: {
  store: ProjectStore;
  clips: Clip[];
  readOnly: boolean;
}) {
  const actions = useActions();
  const id = useId();
  const editor = useComponentEditor<Counter>(store, clips, "counter", ["value"], readOnly);
  const { pick, handlers, keyframe } = editor;
  const on = clips.every(counts) ? true : clips.some(counts) ? null : false;
  const set = (fields: Partial<Counter>) =>
    editor.report(
      store.dispatch({
        type: "text.setCounter",
        payload: { clips: clips.map((c) => c.id), counter: fields },
      }),
    );
  // The slider spans what the number is near; typed values can be anything.
  const value = pick((c) => c.value);
  const reach = Math.max(100, 10 ** Math.ceil(Math.log10(Math.abs(value ?? 0) + 1)));
  const decimals = pick((c) => c.decimals);
  return (
    <PropertySection title={t("links.counter")}>
      <PropertyChoice label={t("links.counter.show")}>
        <div className="r-segmented r-segmented--sm" role="group" aria-label={t("links.counter")}>
          {[false, true].map((counting) => (
            <button
              key={String(counting)}
              type="button"
              aria-pressed={on === counting}
              disabled={readOnly}
              onClick={() => {
                if (on !== counting) actions.run("text.counter");
              }}
            >
              {counting ? t("links.counter.number") : t("links.counter.words")}
            </button>
          ))}
        </div>
      </PropertyChoice>
      {on && (
        <>
          <PropertyRow
            label={t("links.counter.value")}
            keyframe={keyframe(["value"])}
            value={value}
            min={Math.min(0, -reach * ((value ?? 0) < 0 ? 1 : 0))}
            max={reach}
            step={10 ** -(decimals ?? 0)}
            precision={decimals ?? 0}
            defaultValue={0}
            {...handlers("value")}
            typedRange={[-1e15, 1e15]}
          />
          <PropertyRow
            label={t("links.counter.decimals")}
            keyable={false}
            value={decimals}
            min={0}
            max={6}
            step={1}
            defaultValue={0}
            {...handlers("decimals")}
          />
          <Affix
            id={`${id}-prefix`}
            label={t("links.counter.prefix")}
            value={pick((c) => c.prefix)}
            disabled={readOnly}
            onChange={(prefix) => set({ prefix })}
          />
          <Affix
            id={`${id}-suffix`}
            label={t("links.counter.suffix")}
            value={pick((c) => c.suffix)}
            disabled={readOnly}
            onChange={(suffix) => set({ suffix })}
          />
          <PropertyChoice label={t("links.counter.grouping")} id={`${id}-grouping`}>
            <Select<CounterGrouping>
              id={`${id}-grouping`}
              size="sm"
              value={pick((c) => c.grouping)}
              placeholder={t("inspector.mixed")}
              disabled={readOnly}
              options={COUNTER_GROUPINGS.map((g) => ({ value: g, label: GROUPINGS[g] }))}
              onChange={(grouping) => set({ grouping })}
            />
          </PropertyChoice>
        </>
      )}
    </PropertySection>
  );
}

/** A short text before or after the number: Enter or leaving the field records it. */
function Affix({
  id,
  label,
  value,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  value: string | null;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  useEffect(() => setDraft(null), [value]);
  const commit = () => {
    if (draft !== null && draft !== value) onChange(draft);
    setDraft(null);
  };
  return (
    <PropertyChoice label={label} id={id}>
      <div className={`r-field r-field--sm${disabled ? " r-field--disabled" : ""}`}>
        <input
          id={id}
          type="text"
          maxLength={32}
          value={draft ?? value ?? ""}
          placeholder={value === null ? t("inspector.mixed") : ""}
          disabled={disabled}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === "Enter") commit();
            else if (event.key === "Escape") {
              event.stopPropagation();
              setDraft(null);
            }
          }}
        />
      </div>
    </PropertyChoice>
  );
}
