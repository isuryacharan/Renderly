// The AI worker: model downloads (hashed as they stream into OPFS) and speech recognition. One
// job at a time per kind of work is the caller's business; each message carries an id, and
// "cancel" with that id stops it.

import { downloadModel, installedCopy, modelsRoot, removeModel, tidyModels } from "./model-store";
import type { FromWorker, ToWorker, TranscribeValue, WorkerResult } from "./protocol";
import { Cancelled, recognise, recogniser, unloadRecogniser } from "./recognise";
import { openSpeech } from "./speech-audio";

const scope = self as unknown as DedicatedWorkerGlobalScope;
const cancels = new Map<number, () => void>();

const post = (message: FromWorker) => scope.postMessage(message);

function finish(id: number, result: WorkerResult) {
  cancels.delete(id);
  post({ type: "result", id, result });
}

const failure = (error: unknown): WorkerResult =>
  error instanceof Cancelled || (error instanceof DOMException && error.name === "AbortError")
    ? { ok: false, reason: "cancelled" }
    : {
        ok: false,
        reason: "failed",
        message: error instanceof Error ? error.message : String(error),
      };

async function handle(message: ToWorker): Promise<void> {
  const { id } = message;
  switch (message.type) {
    case "cancel":
      cancels.get(id)?.();
      return;
    case "installed": {
      const ids = await tidyModels(await modelsRoot(), message.models);
      finish(id, { ok: true, value: [...ids] });
      return;
    }
    case "remove":
      await removeModel(await modelsRoot(), message.model);
      finish(id, { ok: true, value: null });
      return;
    case "unload":
      await unloadRecogniser();
      finish(id, { ok: true, value: null });
      return;
    case "download": {
      const abort = new AbortController();
      cancels.set(id, () => abort.abort());
      let last = 0;
      await downloadModel(await modelsRoot(), message.model, message.source, {
        signal: abort.signal,
        report: ({ done, total, file }) => {
          const now = performance.now();
          if (now - last < 100 && done < total) return;
          last = now;
          post({ type: "progress", id, done, total, detail: file });
        },
      });
      finish(id, { ok: true, value: null });
      return;
    }
    case "transcribe": {
      let stopped = false;
      cancels.set(id, () => (stopped = true));
      const cancelled = () => stopped;
      const { request } = message;
      const copy = await installedCopy(await modelsRoot(), request.model);
      if (!copy) throw new Error(`${request.model.name} is not downloaded`);
      const source = await openSpeech(request.file, { stream: request.stream, from: request.from });
      if (!source) throw new Error("This file has no sound that can be read");
      try {
        const to = Math.min(request.to ?? source.duration, source.duration);
        const from = Math.min(request.from, to);
        post({ type: "progress", id, done: 0, total: to - from, detail: "loading" });
        const r = await recogniser(request.model, copy, request.runtime, request.device);
        if (cancelled()) throw new Cancelled();
        const heard = await recognise(r, source, {
          from,
          to,
          language: request.language,
          cancelled,
          progress: (done, total) => post({ type: "progress", id, done, total }),
        });
        const value: TranscribeValue = { ...heard, device: r.device };
        finish(id, { ok: true, value });
      } finally {
        source.close();
      }
      return;
    }
  }
}

scope.onmessage = (event: MessageEvent<ToWorker>) => {
  const message = event.data;
  handle(message).catch((error: unknown) => finish(message.id, failure(error)));
};
