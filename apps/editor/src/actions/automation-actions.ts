// Actions for the automation interface (S16.1, decision 0062): turning it on (a window explains it
// and asks for a folder) and stopping it.

import { canPickFolder } from "@renderly/storage";
import type { Action } from "./registry";

export const AUTOMATION_ACTIONS: Action[] = [
  {
    id: "automation.open",
    label: "Let a script work on this project…",
    group: "Project",
    icon: "automation",
    enabled: (ctx) =>
      !ctx.readOnly && ctx.automation?.service.state.status === "off" && canPickFolder(),
    reason: (ctx) =>
      !canPickFolder()
        ? "This browser cannot open folders on disk, which automation works through."
        : ctx.readOnly
          ? "Another tab is editing this project."
          : ctx.automation?.service.state.status === "on"
            ? "Automation is already on."
            : null,
    run: (ctx) => ctx.automation?.open(),
  },
  {
    id: "automation.stop",
    label: "Stop automation",
    group: "Project",
    icon: "stop",
    enabled: (ctx) => ctx.automation?.service.state.status === "on",
    run: (ctx) => ctx.automation?.service.stop(),
  },
];
