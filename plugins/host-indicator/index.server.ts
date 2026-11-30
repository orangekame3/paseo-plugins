import type { PluginServerContext } from "@getpaseo/plugin/server";
import { getHostIdentityRpc, hostIdentitySubscription } from "./shared/contracts";
import { hostIndicatorSettings, type HostIndicatorSettingsValues } from "./shared/settings";
import { buildHostIdentity, collectHostInfo } from "./server/identity";
import { streamHostIdentity } from "./server/identity-stream";

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(hostIndicatorSettings);
  const defaults = hostIndicatorSettings.schema.parse({});
  // Host facts are read on each request so a renamed machine shows up without a reload.
  const resolve = (values: HostIndicatorSettingsValues) => buildHostIdentity(collectHostInfo(), values);

  async function readValues(): Promise<HostIndicatorSettingsValues> {
    try {
      const state = await settings.read();
      if (state.status === "ready") return state.values;
    } catch (error) {
      console.error("[host-indicator] Reading settings failed", error);
    }
    return defaults;
  }

  server.handle(getHostIdentityRpc, async () => resolve(await readValues()));

  server.handle(hostIdentitySubscription, (_input, { push, signal }) => {
    streamHostIdentity({ source: settings, defaults, resolve, push, signal });
  });

  // Subscriptions release themselves when their signal aborts; nothing else to clean up.
  return () => {};
}
