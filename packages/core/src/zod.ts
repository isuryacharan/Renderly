import { z } from "zod";

// Every schema in this package is built through this module, so Zod is told before the first one
// that it may not generate code: otherwise it tries `new Function` once, which the app's content
// security policy refuses and reports (docs/decisions/0029-hosting-headers.md).
z.config({ jitless: true });

export { z };
