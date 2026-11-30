import type { PluginCleanup } from "@getpaseo/plugin";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { InboxScreen } from "./client/inbox-screen";
import { AgentInboxSettingsScreen } from "./client/settings-screen";
import { INBOX_SCREEN_ID, SidebarInbox } from "./client/sidebar-inbox";

export default function contribute(client: PluginClientContext) {
  const removers: PluginCleanup[] = [
    client.addScreen({ id: INBOX_SCREEN_ID, title: "Inbox", Component: InboxScreen }),
    client.addSidebarHeaderItem({ id: "inbox", title: "Inbox", Component: SidebarInbox }),
    client.addSettingsScreen({
      id: "display",
      title: "Display",
      icon: "Inbox",
      Component: AgentInboxSettingsScreen,
    }),
    client.addCommandCenterItem({
      id: "open-inbox",
      title: "Open Agent Inbox",
      icon: "Inbox",
      keywords: ["inbox", "approvals", "questions", "errors", "completed", "attention", "triage"],
      context: "global",
      onSelect: (command) => command.openScreen({ screenId: INBOX_SCREEN_ID }),
    }),
  ];

  return async () => {
    for (const remove of removers.reverse()) {
      try {
        await remove();
      } catch (error) {
        console.warn("[agent-inbox] cleanup failed", error);
      }
    }
  };
}
