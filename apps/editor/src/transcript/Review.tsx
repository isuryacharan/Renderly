// The filler words and silences found in the transcript (S11.5), each with a tick: only ticked
// ones are removed, together, in one step.

import type { ReviewItem } from "@renderly/core";
import { NumericField } from "@renderly/ui/react";
import { ActionTextButton } from "../actions/react";
import { t } from "../i18n";
import { clock, seconds } from "./words";

/** Seconds: which silences are listed, and how much of each stays. */
export interface SilenceChoice {
  longer: number;
  leave: number;
}

export function Review({
  items,
  ticks,
  onTick,
  silence,
  onSilence,
  onGoTo,
}: {
  items: readonly ReviewItem[];
  ticks: ReadonlyMap<string, boolean>;
  onTick: (at: string[], on: boolean) => void;
  silence: SilenceChoice;
  onSilence: (value: SilenceChoice) => void;
  onGoTo: (time: number) => void;
}) {
  const on = (item: ReviewItem) => ticks.get(item.at) ?? item.sure;
  const groups = [
    { kind: "filler", name: t("transcript.review.fillers") },
    { kind: "silence", name: t("transcript.review.silences") },
  ] as const;
  return (
    <section className="transcript__review" aria-label={t("transcript.review.title")}>
      <div className="transcript__review-bar">
        <span className="text-caption">{t("transcript.review.longer")}</span>
        <NumericField
          size="sm"
          label={t("transcript.review.longer")}
          value={silence.longer}
          min={0.2}
          max={30}
          step={0.1}
          precision={1}
          unit="s"
          onChange={(longer) =>
            onSilence({ longer, leave: Math.max(0, Math.min(silence.leave, longer - 0.1)) })
          }
        />
        <span className="text-caption">{t("transcript.review.leave")}</span>
        <NumericField
          size="sm"
          label={t("transcript.review.leave")}
          value={silence.leave}
          min={0}
          max={silence.longer - 0.1}
          step={0.05}
          precision={2}
          unit="s"
          onChange={(leave) => onSilence({ ...silence, leave })}
        />
      </div>
      <div className="transcript__review-list">
        {items.length === 0 && <p className="r-panel__empty">{t("transcript.review.none")}</p>}
        {groups.map(({ kind, name }) => {
          const own = items.filter((i) => i.kind === kind);
          if (own.length === 0) return null;
          const count = own.filter(on).length;
          return (
            <fieldset key={kind} className="transcript__review-group">
              <legend>
                <label className="r-choice">
                  <input
                    type="checkbox"
                    className="r-checkbox"
                    checked={count === own.length}
                    ref={(box) => {
                      if (box) box.indeterminate = count > 0 && count < own.length;
                    }}
                    onChange={(event) =>
                      onTick(
                        own.map((i) => i.at),
                        event.target.checked,
                      )
                    }
                  />
                  {t("transcript.review.group", { name, ticked: count, all: own.length })}
                </label>
              </legend>
              {own.map((item) => {
                const time = clock(item.start);
                const length = seconds(item.end - item.start);
                return (
                  <div key={item.id} className="transcript__review-item" data-kind={item.kind}>
                    <label className="r-choice">
                      <input
                        type="checkbox"
                        className="r-checkbox"
                        checked={on(item)}
                        aria-label={
                          item.kind === "filler"
                            ? t("transcript.review.tickFiller", { word: item.text, time })
                            : t("transcript.review.tickSilence", { seconds: length, time })
                        }
                        onChange={(event) => onTick([item.at], event.target.checked)}
                      />
                      <bdi>
                        {item.kind === "filler"
                          ? item.text
                          : t("transcript.review.seconds", { seconds: length })}
                      </bdi>
                    </label>
                    <button
                      type="button"
                      className="transcript__review-time text-timecode"
                      aria-label={t("transcript.review.goTo", { time })}
                      onClick={() => onGoTo(item.start)}
                    >
                      {time}
                    </button>
                  </div>
                );
              })}
            </fieldset>
          );
        })}
      </div>
      <p className="transcript__note text-caption">{t("transcript.review.hint")}</p>
      <ActionTextButton id="transcript.removeTicked">
        {t("transcript.review.remove", { count: items.filter(on).length })}
      </ActionTextButton>
    </section>
  );
}
