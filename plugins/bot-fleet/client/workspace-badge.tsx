import type { PluginWorkspaceRowBadgeItemProps } from "@getpaseo/plugin/client";
import { WorkspaceRowBadge } from "@getpaseo/plugin/client/ui";
import { botIconFor } from "../shared/bot-icons";
import { SafeBoundary } from "./components";
import { useBotFleet } from "./fleet-store";

function WorkspaceBadgeContent({ host, workspaceId }: PluginWorkspaceRowBadgeItemProps) {
  // Reads the shared store: rows add listeners, never observations or requests.
  const fleet = useBotFleet(host.id);
  if (!fleet.settings.showWorkspaceBadges) return null;
  const badge = fleet.badges.get(workspaceId);
  if (!badge) return null;
  const label = badge.count > 1 ? `${badge.label} ${badge.count}` : badge.label;
  const agents = badge.count === 1 ? "1 agent" : `${badge.count} agents`;
  return (
    <WorkspaceRowBadge
      icon={botIconFor(badge.state)}
      label={label}
      tone={badge.tone}
      accessibilityLabel={`Bot Fleet: ${badge.label}, ${agents}`}
    />
  );
}

export function WorkspaceBadge(props: PluginWorkspaceRowBadgeItemProps) {
  return (
    <SafeBoundary>
      <WorkspaceBadgeContent {...props} />
    </SafeBoundary>
  );
}
