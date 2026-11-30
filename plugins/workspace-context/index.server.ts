import type { PluginServerContext } from "@getpaseo/plugin/server";
import { contextSettingsSubscription } from "./shared/contracts";
import { DEFAULT_SETTINGS, workspaceContextSettings } from "./shared/settings";
import { streamContextSettings } from "./server/settings-stream";

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(workspaceContextSettings);

  // Not async: the subscription stays open until its signal aborts.
  server.handle(contextSettingsSubscription, (_input, { push, signal }) => {
    streamContextSettings(settings, DEFAULT_SETTINGS, push, signal);
  });

  // Subscriptions release themselves when their signal aborts; nothing else to clean up.
  return () => {};
}
