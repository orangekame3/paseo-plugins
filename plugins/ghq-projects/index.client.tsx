import type { PluginCleanup } from "@getpaseo/plugin";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { createGhqScreen } from "./client/ghq-screen";
import { NewWorkspaceGhq } from "./client/new-workspace-ghq";
import { GHQ_SCREEN_ID, GHQ_SETTINGS_ID } from "./client/repo-actions";
import { GhqSettingsScreen } from "./client/settings-screen";
import { SidebarGhq } from "./client/sidebar-ghq";

export default function contribute(client: PluginClientContext) {
  const GhqScreen = createGhqScreen({ openSettings: () => client.openSettings(GHQ_SETTINGS_ID) });

  const removers: PluginCleanup[] = [
    client.addScreen({ id: GHQ_SCREEN_ID, title: "GHQ Projects", Component: GhqScreen }),
    client.addSidebarHeaderItem({ id: "ghq-projects", title: "GHQ Projects", Component: SidebarGhq }),
    client.addCommandCenterItem({
      id: "open-ghq-projects",
      title: "Open GHQ Projects",
      icon: "FolderGit2",
      keywords: ["ghq", "repo", "repository", "project", "workspace", "local"],
      context: "global",
      onSelect: (command) => command.openScreen({ screenId: GHQ_SCREEN_ID }),
    }),
    client.addNewWorkspaceItem({ id: "ghq-repo", Component: NewWorkspaceGhq }),
    client.addSettingsScreen({
      id: GHQ_SETTINGS_ID,
      title: "GHQ",
      icon: "FolderGit2",
      Component: GhqSettingsScreen,
    }),
  ];

  return async () => {
    for (const remove of removers.reverse()) {
      try {
        await remove();
      } catch (error) {
        console.warn("[ghq-projects] cleanup failed", error);
      }
    }
  };
}
