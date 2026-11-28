import type { PluginCleanup } from "@getpaseo/plugin";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { BOT_ICON_IDLE } from "./shared/bot-icons";
import { BotFleetScreen } from "./client/fleet-screen";
import { disposeFleetSources } from "./client/fleet-store";
import { BotFleetSettingsScreen } from "./client/settings-screen";
import { FLEET_SCREEN_ID, SidebarBots } from "./client/sidebar-bots";
import { WorkspaceBadge } from "./client/workspace-badge";

export default function contribute(client: PluginClientContext) {
  const removers: PluginCleanup[] = [
    client.addScreen({ id: FLEET_SCREEN_ID, title: "Bot Fleet", Component: BotFleetScreen }),
    client.addSidebarHeaderItem({ id: "fleet", title: "Bot Fleet", Component: SidebarBots }),
    client.addSettingsScreen({
      id: "display",
      title: "Display",
      icon: "Bot",
      Component: BotFleetSettingsScreen,
    }),
    client.addCommandCenterItem({
      id: "open-fleet",
      title: "Open Bot Fleet",
      icon: "Bot",
      keywords: ["bot", "fleet", "agents", "attention", "permissions", "triage"],
      context: "global",
      onSelect: (command) => command.openScreen({ screenId: FLEET_SCREEN_ID }),
    }),
  ];

  // Workspace row badges arrived after the first plugin clients; skip them on older hosts.
  if (typeof client.addWorkspaceRowBadgeItem === "function") {
    removers.push(
      client.addWorkspaceRowBadgeItem({
        id: "status",
        title: "Bot Fleet status",
        icon: BOT_ICON_IDLE,
        Component: WorkspaceBadge,
      }),
    );
  }

  return async () => {
    for (const remove of removers.reverse()) {
      try {
        await remove();
      } catch (error) {
        console.warn("[bot-fleet] cleanup failed", error);
      }
    }
    await disposeFleetSources();
  };
}
