import { useRpc, type PluginWorkspaceRowBadgeItemProps } from "@getpaseo/plugin/client";
import { WorkspaceRowBadge } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { getStatusRpc } from "../shared/contracts";
import { badgeFor, statusLabel } from "../shared/presentation";
import { STATUSES_QUERY_KEY, useBadgesVisible, useStatusRefreshSignal } from "./signals";

// Live updates drive refreshes; this slow poll only covers missed events after a reconnect.
const FALLBACK_POLL_MS = 60_000;

export function SyncWorkspaceBadge({ workspaceId }: PluginWorkspaceRowBadgeItemProps) {
  const getStatus = useRpc(getStatusRpc);
  const visible = useBadgesVisible();
  useStatusRefreshSignal();

  // Every row shares one query by key, so the sidebar makes one request per refresh.
  const query = useQuery({
    queryKey: STATUSES_QUERY_KEY,
    queryFn: () => getStatus({}),
    refetchInterval: FALLBACK_POLL_MS,
    enabled: visible,
  });

  if (!visible) return null;
  const summary = query.data?.statuses[workspaceId];
  if (!summary) return null;
  const badge = badgeFor(summary);
  if (!badge) return null;
  const branch = summary.branch ? ` (${summary.branch})` : "";
  return (
    <WorkspaceRowBadge
      icon={badge.icon}
      label={badge.label}
      tone={badge.tone}
      accessibilityLabel={`Branch Sync: ${statusLabel(summary.status)}${branch}`}
    />
  );
}
