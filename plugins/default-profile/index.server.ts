import type { PluginServerContext } from "@getpaseo/plugin/server";
import { defaultProfileSettings } from "./shared/settings";

export default function contribute(server: PluginServerContext) {
  // Registering the definition lets clients read and write the host-scoped document.
  server.registerSettings(defaultProfileSettings);
  return () => {};
}
