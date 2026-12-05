// The page's one thumbnail worker (decision record 0021): effect, transition and LUT thumbnails
// all go through it, so the library holds at most one GPU context for them (none while idle).

import { createThumbnailer, type Thumbnailer } from "@renderly/engine";

let worker: Thumbnailer | null = null;

/** The thumbnail worker, started on first use. */
export const thumbnailer = (): Thumbnailer => (worker ??= createThumbnailer());
