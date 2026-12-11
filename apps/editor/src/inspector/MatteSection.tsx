// The Video tab's Track matte section (S7.5, decision 0042): another picture or text clip of the
// sequence whose alpha or brightness shows the selected clip. The source is then never drawn
// itself. Each change is one `matte.set` step; cycles and chains past four are refused by it.

import {
  canMatte,
  matteChain,
  referenceRole,
  type Clip,
  type Project,
  type ProjectStore,
  type Sequence,
} from "@renderly/core";
import { PropertyChoice, PropertySection, Select, useToast } from "@renderly/ui/react";
import { formatDuration } from "../format";
import { t } from "../i18n";

interface Matte {
  source: string;
  channel: "alpha" | "luma";
  invert: boolean;
}

const matteOf = (clip: Clip) =>
  clip.components.find((c) => (c as { type?: string }).type === "matte") as Matte | undefined;

export function MatteSection({
  store,
  project,
  sequence,
  clip,
  readOnly,
  name,
}: {
  store: ProjectStore;
  project: Project;
  sequence: Sequence;
  clip: Clip;
  readOnly: boolean;
  /** A clip's name as the inspector shows it. */
  name: (project: Project, clip: Clip) => string;
}) {
  const toast = useToast();
  const matte = matteOf(clip);
  const places = new Map<string, { clip: Clip }>();
  for (const track of sequence.tracks) for (const c of track.clips) places.set(c.id, { clip: c });
  // Any other picture or text of the sequence that is not matted by this clip already.
  const options = sequence.tracks.flatMap((track) =>
    track.clips
      .filter(
        (c) =>
          c.id !== clip.id &&
          canMatte(referenceRole(track, c)) &&
          !matteChain(places, c.id).chain.includes(clip.id),
      )
      .map((c) => ({
        value: c.id,
        label: t("inspector.parent.option", {
          name: name(project, c),
          start: formatDuration(c.start),
        }),
      })),
  );
  const set = (next: Partial<Omit<Matte, "source">> & { source: string | null }) => {
    const result = store.dispatch({
      type: "matte.set",
      payload: {
        clip: clip.id,
        channel: matte?.channel ?? "alpha",
        invert: matte?.invert ?? false,
        ...next,
      },
    });
    if (!result.ok) toast(result.error.message, { kind: "danger" });
  };
  return (
    <PropertySection
      title={t("inspector.matte")}
      resetDisabled={readOnly || !matte}
      onReset={() => set({ source: null })}
    >
      <PropertyChoice label={t("inspector.matte.source")} id="inspector-matte-source">
        <Select
          id="inspector-matte-source"
          size="sm"
          value={matte?.source ?? ""}
          disabled={readOnly}
          options={[{ value: "", label: t("inspector.matte.none") }, ...options]}
          onChange={(v) => set({ source: v === "" ? null : v })}
        />
      </PropertyChoice>
      {matte && (
        <>
          <PropertyChoice label={t("inspector.matte.channel")} id="inspector-matte-channel">
            <Select
              id="inspector-matte-channel"
              size="sm"
              value={matte.channel}
              disabled={readOnly}
              options={[
                { value: "alpha", label: t("inspector.matte.alpha") },
                { value: "luma", label: t("inspector.matte.luma") },
              ]}
              onChange={(v) => set({ source: matte.source, channel: v as Matte["channel"] })}
            />
          </PropertyChoice>
          <PropertyChoice label={t("inspector.mask.keep")}>
            <div
              className="r-segmented r-segmented--sm"
              role="group"
              aria-label={t("inspector.mask.keep")}
            >
              <button
                type="button"
                aria-pressed={!matte.invert}
                disabled={readOnly}
                onClick={() => set({ source: matte.source, invert: false })}
              >
                {t("inspector.matte.shown")}
              </button>
              <button
                type="button"
                aria-pressed={matte.invert}
                disabled={readOnly}
                onClick={() => set({ source: matte.source, invert: true })}
              >
                {t("inspector.matte.hidden")}
              </button>
            </div>
          </PropertyChoice>
        </>
      )}
    </PropertySection>
  );
}
