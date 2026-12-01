import type { PluginCleanup } from "@getpaseo/plugin";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { BranchSyncSettingsScreen } from "./client/settings-screen";
import { requestStatusRefresh, setBadgesVisible } from "./client/signals";
import { SyncWorkspaceBadge } from "./client/sync-badge";
import { SyncPanel } from "./client/sync-panel";
import { displaySettingsSubscription, syncNowRpc, syncUpdatesSubscription } from "./shared/contracts";

const PANEL_ID = "branch-sync";
const ICON = "RefreshCw";
const KEYWORDS = ["sync", "fetch", "pull", "remote", "branch", "git"];

type Done = void;

export default function contribute(client: PluginClientContext) {
  const lifetime = new AbortController();

  const syncWorkspace = async (workspaceId: string, cwd: string): Promise<Done> => {
    const result = await client.rpc(syncNowRpc, { workspaceId, cwd });
    requestStatusRefresh();
    // Paseo reports a thrown error to the user, which is how a failed sync explains itself.
    if (!result.ok) throw new Error(result.reason ?? "Sync failed.");
  };

  // One subscription per client: every badge row and panel refreshes from the shared queries.
  const updates = client.subscribe(syncUpdatesSubscription, {}, () => requestStatusRefresh());
  updates.ready.catch((error) => {
    if (!lifetime.signal.aborted) console.error("[branch-sync] Update subscription failed", error);
  });
  const display = client.subscribe(displaySettingsSubscription, {}, (event) => setBadgesVisible(event.showBadges));
  display.ready.catch((error) => {
    if (!lifetime.signal.aborted) console.error("[branch-sync] Display settings subscription failed", error);
  });

  const removers: PluginCleanup[] = [
    client.addWorkspacePanel({
      id: PANEL_ID,
      title: "Branch Sync",
      icon: ICON,
      Component: SyncPanel,
    }),
    client.addSettingsScreen({
      id: "config",
      title: "Branch Sync",
      icon: ICON,
      Component: BranchSyncSettingsScreen,
    }),
    client.addSlashCommand({
      name: "sync",
      description: "Fetch this branch and fast-forward it when it is safe",
      argumentHint: "",
      context: "workspace",
      onSubmit: async ({ workspace, args, openPanel }) => {
        if (args.trim() !== "") throw new Error("Usage: /sync");
        openPanel(PANEL_ID);
        await syncWorkspace(workspace.id, workspace.directory);
      },
    }),
    client.addCommandCenterItem({
      id: "sync",
      title: "Sync branch with remote",
      icon: ICON,
      keywords: KEYWORDS,
      context: "workspace",
      onSelect: async ({ workspace, openPanel }) => {
        openPanel(PANEL_ID);
        await syncWorkspace(workspace.id, workspace.directory);
      },
    }),
    client.addCommandCenterItem({
      id: "open",
      title: "Open Branch Sync",
      icon: ICON,
      keywords: KEYWORDS,
      context: "workspace",
      onSelect: ({ openPanel }) => openPanel(PANEL_ID),
    }),
    client.addCommandCenterItem({
      id: "configure",
      title: "Configure Branch Sync",
      icon: ICON,
      keywords: [...KEYWORDS, "settings"],
      context: "global",
      onSelect: (command) => command.openSettings("config"),
    }),
  ];

  // Older clients predate workspace row badges.
  if (typeof client.addWorkspaceRowBadgeItem === "function") {
    removers.push(
      client.addWorkspaceRowBadgeItem({
        id: "status",
        title: "Branch Sync status",
        icon: ICON,
        Component: SyncWorkspaceBadge,
      }),
    );
  }

  return async () => {
    lifetime.abort();
    await Promise.allSettled([updates.release(), display.release()]);
    for (const remove of removers.reverse()) await remove();
  };
}
