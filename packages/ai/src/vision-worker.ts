// The vision worker (S11.1): person masks, one chunk of a file at a time. It is apart from the
// speech worker because one window of speech holds that worker's thread for seconds.

import { loadPersonModel, type PersonModel } from "./person-model";
import { PersonReader } from "./person-reader";
import type { AnalyseRequest, FromVision, ToVision } from "./vision-protocol";

const scope = self as unknown as DedicatedWorkerGlobalScope;

/** Files kept open, most recently used last: two clips playing at once keep their decoders. */
const READERS = 3;
const readers = new Map<string, PersonReader>();
let model: { key: string; loaded: Promise<PersonModel> } | null = null;

function modelFor({ model: wanted, runtime, device }: AnalyseRequest): Promise<PersonModel> {
  const key = `${wanted.id}@${wanted.revision}:${device}`;
  if (model?.key !== key) {
    const loaded = loadPersonModel(wanted, runtime, device);
    const entry = { key, loaded };
    model = entry;
    loaded.catch(() => {
      if (model === entry) model = null;
    });
  }
  return (model as { loaded: Promise<PersonModel> }).loaded;
}

async function analyse(request: AnalyseRequest): Promise<Omit<FromVision & { ok: true }, "id">> {
  const person = await modelFor(request);
  const started = performance.now();
  let reader = readers.get(request.media);
  if (reader) readers.delete(request.media);
  else reader = new PersonReader(request.file);
  readers.set(request.media, reader);
  for (const [media, old] of readers) {
    if (readers.size <= READERS) break;
    readers.delete(media);
    void old.dispose();
  }
  const runs = reader.runs;
  try {
    const { packed, frames } = await reader.chunk(person, request.chunk);
    return {
      ok: true,
      packed,
      frames,
      runs: reader.runs - runs,
      ms: performance.now() - started,
      device: person.device,
    };
  } catch (error) {
    readers.delete(request.media);
    void reader.dispose().catch(() => undefined);
    throw error;
  }
}

let turn: Promise<void> = Promise.resolve();

scope.onmessage = (event: MessageEvent<ToVision>) => {
  const { id, request } = event.data;
  turn = turn.then(async () => {
    try {
      const answer: FromVision = { id, ...(await analyse(request)) };
      scope.postMessage(answer, [answer.packed.buffer]);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      scope.postMessage({ id, ok: false, message } satisfies FromVision);
    }
  });
};
