# Models and transcripts

On-device models (speech recognition first, S4.7) are downloaded only after the person agrees, and
can be removed again. The model list shows what each model is and costs; a transcript shows the
words a model heard.

- **Consent first.** A download always goes through a dialog that names the model, its size, its
  licence (a link) and where it comes from, and says that media and transcripts stay on the
  device. The dialog's main button says "Download"; Escape or "Not now" leaves nothing behind.
- **A model row** has the model's name, its facts in one line ("99 languages · 206.2 MB · MIT
  licence"), its state and its actions. The state is always a word with an icon: "Not
  downloaded" (`download`), "Downloading 40%" with a progress bar, "Downloaded" (`check`), "In
  use" (`locked`). Remove is refused while a model is in use or downloading.
- Download, Cancel and Remove are actions from the registry (`ai.download`, `ai.cancelDownload`,
  `ai.removeModel`), shown as small text buttons with their icon; a download also shows in the
  jobs list, where it can be cancelled too.
- **A transcript** is a list, one row per word: its start time (mono), the word, and the model's
  confidence (mono). A word under 50% confidence is underlined with dots, so it is not told by
  colour alone. Rows alternate between the dialog's surface and `surface`.
- Sizes use `formatBytes`; times use the timeline's time format.
- **Generate captions** is a form of three drop-downs (what to caption, language, model) and one
  line saying how many clips and how much sound will be heard and what is left out, with the
  reason in words ("1 clip on a muted track"). With no model downloaded, the model field is off
  and a button offers the default model's download, which goes through the consent dialog. While
  it runs, the main button turns into Cancel and a progress bar names the clip being heard
  ("Clip 1/2"). Nothing is added to the project until every clip is heard; a cancel says so.

## In code

- **Styles**: `.r-models`, `.r-model`, `.r-model__state`, `.r-models__note`, `.r-transcript` in
  `packages/ui/src/styles/components/models.css`
- **React**: `SpeechModelsDialog`, `DownloadConsentDialog`, `TranscribeDialog` in
  `apps/editor/src/ai/SpeechDialogs.tsx`; `GenerateCaptionsDialog` in
  `apps/editor/src/ai/GenerateCaptions.tsx`
- **Service**: `SpeechService` in `packages/ai/src/speech.ts`
