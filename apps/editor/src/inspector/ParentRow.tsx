// The Transform section's Parent row (S7.3, decision 0042): which clip the selected clips move
// with. Choosing one is one `transform.parent` step; the children keep their place on screen at
// the playhead when they can (no keys that move them), else keep their own values.

import {
  canParent,
  hasPlacementKeys,
  parentChain,
  parentOf,
  referenceRole,
  type Clip,
  type Project,
  type ProjectStore,
  type Sequence,
} from "@renderly/core";
import { PropertyChoice, Select, useToast } from "@renderly/ui/react";
import { useActions } from "../actions/react";
import { formatDuration } from "../format";
import { t } from "../i18n";

export function ParentRow({
  store,
  project,
  sequence,
  clips,
  readOnly,
  name,
}: {
  store: ProjectStore;
  project: Project;
  sequence: Sequence;
  clips: Clip[];
  readOnly: boolean;
  /** A clip's name as the inspector shows it. */
  name: (project: Project, clip: Clip) => string;
}) {
  const toast = useToast();
  const actions = useActions();
  const view = actions.ctx.view;
  const selected = new Set(clips.map((c) => c.id));
  const byId = new Map<string, { clip: Clip }>();
  for (const track of sequence.tracks) for (const clip of track.clips) byId.set(clip.id, { clip });
  const parents = clips.map((clip) => parentOf(clip) ?? "");
  const value = parents.every((p) => p === parents[0]) ? (parents[0] ?? "") : null;
  // A clip may follow any picture, text or null of the sequence that is not selected and does
  // not already follow one of the selected clips (that would be a cycle).
  const options = sequence.tracks.flatMap((track) =>
    track.clips
      .filter(
        (clip) =>
          canParent(referenceRole(track, clip)) &&
          !selected.has(clip.id) &&
          !parentChain(byId, clip.id).chain.some((id) => selected.has(id)),
      )
      .map((clip) => ({
        value: clip.id,
        label: t("inspector.parent.option", {
          name: name(project, clip),
          start: formatDuration(clip.start),
        }),
      })),
  );
  const choose = (next: string) => {
    const result = store.dispatch({
      type: "transform.parent",
      payload: {
        clips: clips.map((c) => c.id),
        parent: next === "" ? null : next,
        keepPlace: !clips.some(hasPlacementKeys),
        time: view.get().playhead,
      },
    });
    if (!result.ok) toast(result.error.message, { kind: "danger" });
  };
  return (
    <PropertyChoice label={t("inspector.parent")} id="inspector-parent">
      <Select
        id="inspector-parent"
        size="sm"
        value={value}
        placeholder={t("inspector.mixed")}
        disabled={readOnly}
        options={[{ value: "", label: t("inspector.parent.none") }, ...options]}
        onChange={choose}
      />
    </PropertyChoice>
  );
}
