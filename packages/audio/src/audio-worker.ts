// Worker entry point for audio decoding. Created by `createAudioOutput()`.

import { serveHeartbeat, type Endpoint } from "@renderly/media";
import { serveAudioDecoder } from "./audio-decoder";

serveHeartbeat(self);
serveAudioDecoder(self as unknown as Endpoint);
