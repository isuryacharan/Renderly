// Worker entry point for exports. Created by `createExporter()`.

import { serveHeartbeat, type Endpoint } from "@renderly/media";
import { serveExporter } from "./exporter";

serveHeartbeat(self);
serveExporter(self as unknown as Endpoint);
