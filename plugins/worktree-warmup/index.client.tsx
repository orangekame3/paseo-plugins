import type { PluginCleanup } from "@getpaseo/plugin";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { WorktreeWarmupSettingsScreen } from "./client/settings-screen";
import { requestStatusRefresh, setBadgesVisible } from "./client/signals";
import { WarmupPanel } from "./client/warmup-panel";
import { WarmupWorkspaceBadge } from "./client/workspace-badge";
import { displaySettingsSubscription, runWarmupRpc, warmupUpdatesSubscription } from "./shared/contracts";

const PANEL_ID = "warmup";
const KEYWORDS = ["warmup", "worktree", "env", "setup", "install"];

interface RunWarmupInput {
  workspaceId: string;
  cwd?: string;
  includeSetup?: boolean;
}
type Done = void;

export default function contribute(client: PluginClientContext) {
  const lifetime = new AbortController();

  const runWarmup = async (input: RunWarmupInput): Promise<Done> => {
    const result = await client.rpc(runWarmupRpc, input);
    requestStatusRefresh();
    // Paseo reports a thrown error to the user, which is how a refused run explains itself.
    if (!result.started) throw new Error(result.reason ?? "Warmup did not start.");
  };

  // One subscription per client: every badge row and panel refreshes from the shared queries.
  const updates = client.subscribe(warmupUpdatesSubscription, {}, () => requestStatusRefresh());
  updates.ready.catch((error) => {
    if (!lifetime.signal.aborted) console.error("[worktree-warmup] Update subscription failed", error);
  });
  const display = client.subscribe(displaySettingsSubscription, {}, (event) => setBadgesVisible(event.showWorkspaceBadges));
  display.ready.catch((error) => {
    if (!lifetime.signal.aborted) console.error("[worktree-warmup] Display settings subscription failed", error);
  });

  const removers: PluginCleanup[] = [
    client.addWorkspacePanel({
      id: PANEL_ID,
      title: "Worktree Warmup",
      icon: "Flame",
      Component: WarmupPanel,
    }),
    client.addSettingsScreen({
      id: "config",
      title: "Worktree Warmup",
      icon: "Flame",
      Component: WorktreeWarmupSettingsScreen,
    }),
    client.addSlashCommand({
      name: "warmup",
      description: "Copy local files into this worktree and optionally run setup",
      argumentHint: "[setup]",
      context: "workspace",
      onSubmit: async ({ workspace, args, openPanel }) => {
        const arg = args.trim().toLowerCase();
        if (arg !== "" && arg !== "setup") throw new Error("Usage: /warmup [setup]");
        openPanel(PANEL_ID);
        await runWarmup({
          workspaceId: workspace.id,
          cwd: workspace.directory,
          includeSetup: arg === "setup" ? true : undefined,
        });
      },
    }),
    client.addCommandCenterItem({
      id: "run",
      title: "Warm up worktree",
      icon: "Flame",
      keywords: KEYWORDS,
      context: "workspace",
      onSelect: async ({ workspace, openPanel }) => {
        openPanel(PANEL_ID);
        await runWarmup({ workspaceId: workspace.id, cwd: workspace.directory });
      },
    }),
    client.addCommandCenterItem({
      id: "open",
      title: "Open Worktree Warmup",
      icon: "Flame",
      keywords: KEYWORDS,
      context: "workspace",
      onSelect: ({ openPanel }) => openPanel(PANEL_ID),
    }),
    client.addCommandCenterItem({
      id: "configure",
      title: "Configure Worktree Warmup",
      icon: "Flame",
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
        title: "Worktree Warmup status",
        icon: "Flame",
        Component: WarmupWorkspaceBadge,
      }),
    );
  }

  return async () => {
    lifetime.abort();
    await Promise.allSettled([updates.release(), display.release()]);
    for (const remove of removers.reverse()) await remove();
  };
}
