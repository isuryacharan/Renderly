// A compound clip in the inspector (S7.2): what it holds, and opening or expanding it.

import type { Clip, Project } from "@renderly/core";
import { Icon, PropertyChoice, PropertySection } from "@renderly/ui/react";
import { ActionTextButton, useActions } from "../actions/react";
import { t } from "../i18n";

export function CompoundSection({ project, clip }: { project: Project; clip: Clip }) {
  const actions = useActions();
  const nested = project.sequences.find((s) => s.id === clip.sequence);
  if (!nested) return null;
  const clips = nested.tracks.reduce((n, track) => n + track.clips.length, 0);
  const others = project.sequences
    .flatMap((s) => s.tracks)
    .flatMap((track) => track.clips)
    .filter((c) => c.sequence === nested.id && c.id !== clip.id).length;
  const why = actions.whyDisabled("compound.expand");
  return (
    <PropertySection title={t("compound.title")}>
      <PropertyChoice label={t("compound.contents")}>
        <span className="inspector__contents text-small">
          <Icon name="compound" />
          {t("compound.contents.clips", { count: clips })},{" "}
          {t("compound.contents.tracks", { count: nested.tracks.length })}
        </span>
      </PropertyChoice>
      {others > 0 && (
        <p className="inspector__note text-small">{t("compound.shared", { count: others })}</p>
      )}
      <div className="inspector__toggles">
        <ActionTextButton id="compound.open">{t("compound.open")}</ActionTextButton>
        <ActionTextButton id="compound.expand">{t("compound.expand")}</ActionTextButton>
      </div>
      {why && <p className="inspector__note text-small">{why}</p>}
    </PropertySection>
  );
}
