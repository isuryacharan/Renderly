// The open project's analysis cache (S9.2, decision 0047): one per session, shared by the
// timeline's waveforms and speech recognition. Only the writer tab writes; the media the project
// uses are evicted last.

import { AnalysisCache, mediaFolder, type ProjectSession } from "@renderly/storage";

const caches = new WeakMap<ProjectSession, AnalysisCache>();

export function analysisCacheFor(session: ProjectSession): AnalysisCache {
  let cache = caches.get(session);
  if (!cache) {
    cache = new AnalysisCache(session.dir, {
      writable: () => session.role === "writer",
      pinned: () => {
        const folders: string[] = [];
        for (const item of session.store.project.media) {
          const streams = Math.max(1, item.audio?.streams ?? 1);
          for (let s = 0; s < streams; s++) folders.push(mediaFolder(item.fingerprint, s));
        }
        return folders;
      },
    });
    caches.set(session, cache);
  }
  return cache;
}
