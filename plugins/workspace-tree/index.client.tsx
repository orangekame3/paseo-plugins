import type { PluginClientContext } from "@getpaseo/plugin/client";
import { WorkspaceTreeSettingsScreen } from "./client/settings-screen";
import { WorkspaceTreeView } from "./client/sidebar-view";
import { HierarchyBadge } from "./client/workspace-badge";

export default function contribute(client: PluginClientContext) {
  const removers = [
    client.addSidebarView({
      id: "workspace-tree",
      title: "Workspace Tree",
      description: "Projects with child workspaces nested under their parents.",
      Component: WorkspaceTreeView,
    }),
    client.addWorkspaceRowBadgeItem({
      id: "workspace-hierarchy",
      title: "Workspace hierarchy",
      icon: "GitBranch",
      Component: HierarchyBadge,
    }),
    client.addSettingsScreen({
      id: "settings",
      title: "Workspace Tree",
      icon: "ListTree",
      Component: WorkspaceTreeSettingsScreen,
    }),
  ];
  return () => {
    for (const remove of removers) remove();
  };
}
