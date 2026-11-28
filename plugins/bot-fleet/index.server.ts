import type { PluginServerContext } from "@getpaseo/plugin/server";
import { botFleetSettings } from "./shared/settings";

export default function contribute(server: PluginServerContext) {
  // Registering the definition lets clients read and write the host-scoped display document.
  // Agents, workspaces, config, and permission responses all go through the client's Paseo API.
  server.registerSettings(botFleetSettings);
  return () => {};
}
