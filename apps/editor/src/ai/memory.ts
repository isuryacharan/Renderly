// A speech model too big for this browser, in plain words. The runtime builds a model's sessions
// in WebAssembly memory, which a 32-bit browser caps near 1 GB: large-v3 turbo and small cannot
// load there, and the runtime's own message ("Can't create a session ... std::bad_alloc") means
// nothing to a person. The windows check the model against what the browser gives before a run
// (`tooBigText`), and turn a failure that is the same thing into the same words (`failureText`),
// suggesting the models that do fit.
//
// Pure (the catalogue and the measured memory are passed in), so it is unit-tested.

import { isOutOfMemory, modelMemoryMb, type SpeechModel } from "@renderly/ai";
import { localeTag, t } from "../i18n";

/** The other models that fit in `availableMb` and need less than `model`, largest first. */
export function smallerModels(
  model: SpeechModel,
  catalogue: readonly SpeechModel[],
  availableMb: number,
): SpeechModel[] {
  const need = modelMemoryMb(model);
  return catalogue
    .filter((m) => m.id !== model.id)
    .map((m) => ({ m, need: modelMemoryMb(m) }))
    .filter(({ need: n }) => n < need && n <= availableMb)
    .sort((a, b) => b.need - a.need)
    .map(({ m }) => m);
}

function suggestion(models: readonly SpeechModel[]): string {
  if (models.length === 0) return t("ai.memory.tryBrowser");
  let list: string;
  try {
    list = new Intl.ListFormat(localeTag(), { type: "disjunction" }).format(
      models.map((m) => m.name),
    );
  } catch {
    list = models.map((m) => m.name).join(", ");
  }
  return t("ai.memory.tryOther", { models: list });
}

/**
 * Why `model` cannot run in this browser, or null when it fits. `availableMb` is what the
 * browser gives one WebAssembly memory (Infinity when it gives more than any model needs).
 */
export function tooBigText(
  model: SpeechModel,
  catalogue: readonly SpeechModel[],
  availableMb: number,
): string | null {
  const need = modelMemoryMb(model);
  if (need <= availableMb) return null;
  return `${t("ai.memory.tooBig", { name: model.name, need, available: availableMb })} ${suggestion(
    smallerModels(model, catalogue, availableMb),
  )}`;
}

/**
 * The words for a failed run of `model`: the runtime's message when it is something else, plain
 * words and a smaller model when it ran out of memory.
 */
export function failureText(
  message: string,
  model: SpeechModel | undefined,
  catalogue: readonly SpeechModel[],
  availableMb: number,
): string {
  if (!isOutOfMemory(message)) return message;
  const name = model?.name ?? "";
  const smaller = model ? smallerModels(model, catalogue, availableMb) : [];
  return `${t("ai.memory.ranOut", { name })} ${suggestion(smaller)}`;
}

/**
 * The model a window starts with among the downloaded ones: the default when it fits, else the
 * largest downloaded model that fits, else the default or the first (whose words then say why it
 * cannot run).
 */
export function startingModel(
  installed: readonly SpeechModel[],
  defaultId: string,
  availableMb: number,
): string | null {
  const preferred = installed.find((m) => m.id === defaultId);
  if (preferred && modelMemoryMb(preferred) <= availableMb) return preferred.id;
  const fitting = installed
    .filter((m) => modelMemoryMb(m) <= availableMb)
    .sort((a, b) => modelMemoryMb(b) - modelMemoryMb(a));
  return (fitting[0] ?? preferred ?? installed[0])?.id ?? null;
}
