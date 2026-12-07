import type { PluginCleanup } from "@getpaseo/plugin";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { AgentBrowserComposerToggle } from "./client/composer-toggle";
import { AgentBrowserSettingsScreen } from "./client/settings-screen";

export default function contribute(client: PluginClientContext) {
  const removers: PluginCleanup[] = [
    client.addComposerItem({ id: "browser", Component: AgentBrowserComposerToggle }),
    client.addSettingsScreen({
      id: "config",
      title: "Agent Browser",
      icon: "Globe",
      Component: AgentBrowserSettingsScreen,
    }),
  ];
  return () => {
    for (const remove of removers) remove();
  };
}
