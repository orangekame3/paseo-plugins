import type { PluginClientContext } from "@getpaseo/plugin/client";
import { ComposerDefault } from "./client/composer-default";
import { NewWorkspaceProjectWatcher } from "./client/project-signal";
import { DefaultProfileSettingsScreen } from "./client/settings-screen";

export default function contribute(client: PluginClientContext) {
  const removers = [
    client.addComposerItem({ id: "default-profile", Component: ComposerDefault }),
    client.addNewWorkspaceItem({ id: "project-watcher", Component: NewWorkspaceProjectWatcher }),
    client.addSettingsScreen({
      id: "defaults",
      title: "Defaults",
      icon: "SlidersHorizontal",
      Component: DefaultProfileSettingsScreen,
    }),
    client.addCommandCenterItem({
      id: "open-defaults",
      title: "Configure default profile",
      icon: "SlidersHorizontal",
      keywords: ["default", "profile", "model", "provider"],
      context: "global",
      onSelect: (command) => command.openSettings("defaults"),
    }),
  ];
  return async () => {
    for (const remove of removers.reverse()) await remove();
  };
}
