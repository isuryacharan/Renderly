// The fonts dialog (S4.2): the font picker over the whole catalogue, the font source setting,
// and the project's fonts with their state (saved, from a file, or missing with the stand-in
// shown in its place). "Add to the project" saves the chosen style's files into the project
// folder. Until text clips exist (S4.3) this is how fonts reach a project.

import type { FontCatalogue } from "@renderly/fonts";
import type { ProjectFont } from "@renderly/core";
import { Button, Dialog, Icon, Select } from "@renderly/ui/react";
import { useEffect, useId, useMemo, useState, useSyncExternalStore } from "react";
import { ActionButton, ActionTextButton } from "../actions/react";
import type { FontChoice } from "../actions/registry";
import { t } from "../i18n";
import { fontCatalogue } from "./catalogue";
import { FontPicker } from "./FontPicker";
import type { ProjectFonts } from "./project-fonts";
import { fontSettings, mirrorBaseUrl } from "./settings";

/** A face's state as the dialog shows it. */
export interface FaceState {
  status: "ok" | "missing";
  /** The stand-in's family, when missing and one was found. */
  substitute?: string;
}

/** Works out every face's state (reads files that have not been read yet). */
export async function faceStates(
  fonts: ProjectFonts,
  faces: readonly ProjectFont[],
): Promise<Map<string, FaceState>> {
  const out = new Map<string, FaceState>();
  for (const face of faces) {
    if (await fonts.library.available(face)) {
      out.set(face.id, { status: "ok" });
      continue;
    }
    const resolution = await fonts.library.resolve({
      family: face.family,
      weight: face.weight,
      italic: face.italic,
    });
    out.set(face.id, {
      status: "missing",
      ...(resolution.status === "substituted" ? { substitute: resolution.key.family } : {}),
    });
  }
  return out;
}

const faceName = (face: ProjectFont) =>
  `${face.family} ${face.axes?.["wght"] ? `${face.axes["wght"][0]}–${face.axes["wght"][1]}` : face.weight}${face.italic ? ` ${t("fonts.italic").toLowerCase()}` : ""}`;

export function FontsDialog({
  open,
  onClose,
  fonts,
  faces,
  choice,
  onChoice,
}: {
  open: boolean;
  onClose: () => void;
  fonts: ProjectFonts;
  faces: readonly ProjectFont[];
  /** The font chosen in the picker, which "Add to the project" adds. */
  choice: FontChoice | null;
  onChoice: (choice: FontChoice) => void;
}) {
  const [catalogue, setCatalogue] = useState<FontCatalogue | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [states, setStates] = useState<Map<string, FaceState>>(new Map());
  const [libraryTick, setLibraryTick] = useState(0);
  const sourceId = useId();
  useSyncExternalStore(
    (l) => fontSettings.subscribe(l),
    () => fontSettings.revision(),
  );

  useEffect(() => {
    if (!open || catalogue) return;
    let cancelled = false;
    fontCatalogue()
      .then((c) => !cancelled && setCatalogue(c))
      .catch((error: unknown) => !cancelled && setProblem(String(error)));
    return () => {
      cancelled = true;
    };
  }, [open, catalogue]);

  useEffect(() => fonts.subscribe(() => setLibraryTick((n) => n + 1)), [fonts]);
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void faceStates(fonts, faces).then((s) => !cancelled && setStates(s));
    return () => {
      cancelled = true;
    };
  }, [open, fonts, faces, libraryTick]);

  const projectFamilies = useMemo(() => new Set(faces.map((f) => f.family)), [faces]);
  const missingFamilies = useMemo(
    () => new Set(faces.filter((f) => states.get(f.id)?.status === "missing").map((f) => f.family)),
    [faces, states],
  );
  const mirror = mirrorBaseUrl();

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t("fonts.title")}
      wide
      actions={
        <>
          <ActionTextButton id="fonts.addLocal" />
          <span className="r-toolbar__spacer" />
          <Button onClick={onClose}>{t("fonts.close")}</Button>
          <ActionTextButton id="fonts.add" />
        </>
      }
    >
      {!catalogue ? (
        <p className="r-font-picker__hint text-small" role="status">
          {problem ? t("fonts.loadFailed", { problem }) : t("fonts.loading")}
        </p>
      ) : (
        <FontPicker
          catalogue={catalogue}
          value={choice}
          onChange={onChoice}
          projectFamilies={projectFamilies}
          missingFamilies={missingFamilies}
        />
      )}
      <div className="r-font-picker__toolbar">
        <label className="text-small" htmlFor={sourceId}>
          {t("fonts.source")}
        </label>
        <Select<"google" | "mirror">
          id={sourceId}
          className="r-font-picker__filter"
          size="sm"
          value={fontSettings.source().kind}
          options={[
            { value: "google", label: t("fonts.source.google") },
            {
              value: "mirror",
              label: mirror ? t("fonts.source.mirror") : t("fonts.source.noMirror"),
              disabled: !mirror,
            },
          ]}
          onChange={(kind) => fontSettings.setSource(kind)}
        />
        <span className="r-toolbar__spacer" />
        <ActionButton id="fonts.retry" />
      </div>
      <section aria-label={t("fonts.project")}>
        <h3 className="r-label text-caption">{t("fonts.project")}</h3>
        {faces.length === 0 ? (
          <p className="r-font-picker__hint text-small">{t("fonts.project.none")}</p>
        ) : (
          <ul className="r-font-picker__project">
            {faces.map((face) => {
              const state = states.get(face.id);
              return (
                <li key={face.id} className="r-font-picker__face" data-font-face={face.id}>
                  <span className="r-font-picker__face-name text-small">{faceName(face)}</span>
                  <span className="text-caption r-font-picker__hint">
                    {face.files.map((f) => f.subset).join(", ")}
                  </span>
                  {state?.status === "missing" ? (
                    <span className="r-badge r-badge--warning" data-font-state="missing">
                      <Icon name="warning" />
                      {state.substitute
                        ? t("fonts.project.missingStand", { substitute: state.substitute })
                        : t("fonts.project.missingNone")}
                    </span>
                  ) : state?.status === "ok" ? (
                    <span className="r-badge" data-font-state="ok">
                      <Icon name="check" />
                      {face.source === "local" ? t("fonts.project.local") : t("fonts.project.ok")}
                    </span>
                  ) : null}
                  <ActionButton id="fonts.remove" args={{ id: face.id }} />
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </Dialog>
  );
}
