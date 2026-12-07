import type { PluginClientContext } from "@getpaseo/plugin/client";
import { CleanupSettingsScreen } from "./client/settings";
import { cleanupRun, cleanupStatus } from "./shared/rpc";
import { CLEANUP_SETTINGS_SCREEN_ID } from "./shared/settings";

export default function contribute(client: PluginClientContext) {
  const removers = [
    client.addSettingsScreen({
      id: CLEANUP_SETTINGS_SCREEN_ID,
      title: "Stale Workspace Cleaner",
      icon: "Archive",
      Component: CleanupSettingsScreen,
    }),
    client.addCommandCenterItem({
      id: "open-settings",
      title: "Open Stale Workspace Cleaner settings",
      icon: "Archive",
      keywords: ["stale", "cleanup", "archive", "worktree"],
      context: "global",
      onSelect({ openSettings }) {
        openSettings(CLEANUP_SETTINGS_SCREEN_ID);
      },
    }),
    client.addCommandCenterItem({
      id: "preview-stale-workspaces",
      title: "Preview stale workspaces (dry run)",
      icon: "Search",
      keywords: ["stale", "cleanup", "archive", "worktree", "dry run"],
      context: "global",
      async onSelect({ rpc, openSettings }) {
        // The settings screen shows the report this run stores as the latest one.
        await rpc(cleanupRun, { dryRun: true });
        openSettings(CLEANUP_SETTINGS_SCREEN_ID);
      },
    }),
  ];

  // Hand the daemon subprocess a session early so scheduled checks need not wait for a hook.
  void client.rpc(cleanupStatus, {}).catch(() => undefined);

  return () => {
    for (const remove of removers) remove();
  };
}
