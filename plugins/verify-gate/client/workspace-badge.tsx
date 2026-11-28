import { useRpc, useSettings, type PluginWorkspaceRowBadgeItemProps } from "@getpaseo/plugin/client";
import { WorkspaceRowBadge } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { getWorkspaceStatusesRpc } from "../shared/contracts";
import { workspaceBadgeFor } from "../shared/presentation";
import { verifyGateSettings } from "../shared/settings";
import { STATUSES_QUERY_KEY, useStatusRefreshSignal } from "./signals";

const POLL_INTERVAL_MS = 4000;

export function VerifyGateWorkspaceBadge({ workspaceId }: PluginWorkspaceRowBadgeItemProps) {
  const settings = useSettings(verifyGateSettings);
  const getStatuses = useRpc(getWorkspaceStatusesRpc);
  const visible = settings.status !== "ready" || settings.values.showWorkspaceBadges;
  useStatusRefreshSignal();

  // Every row shares one query by key, so the sidebar makes one request per interval.
  const query = useQuery({
    queryKey: STATUSES_QUERY_KEY,
    queryFn: () => getStatuses({}),
    refetchInterval: POLL_INTERVAL_MS,
    enabled: visible,
  });

  if (!visible) return null;
  const status = query.data?.statuses[workspaceId];
  if (!status) return null;
  const badge = workspaceBadgeFor(status.status);
  return (
    <WorkspaceRowBadge
      icon={badge.icon}
      label={badge.label}
      tone={badge.tone}
      accessibilityLabel={`Verify Gate: ${badge.label}, ${status.command}`}
    />
  );
}
