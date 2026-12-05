// Worker entry point. Created by `createPreview()`.

import { serveHeartbeat } from "@renderly/media";
import { serveRenderer, type RendererScope } from "./renderer";

serveHeartbeat(self);
serveRenderer(self as unknown as RendererScope);
