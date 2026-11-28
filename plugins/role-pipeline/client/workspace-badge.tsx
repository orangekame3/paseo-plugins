import type { PluginWorkspaceRowBadgeItemProps } from "@getpaseo/plugin/client";
import { WorkspaceRowBadge } from "@getpaseo/plugin/client/ui";
import { MODE_LABELS, STATUS_LABELS, workspaceBadgeFor } from "../shared/presentation";
import { useDisplaySettings, useWorkspacePipelines } from "./pipeline-store";

export function PipelineWorkspaceBadge({ workspaceId }: PluginWorkspaceRowBadgeItemProps) {
  // Display settings arrive once per host; until they do, and while badges are off, this row holds
  // no pipeline subscription.
  const display = useDisplaySettings();
  const visible = display?.showWorkspaceBadges === true;
  const { runs } = useWorkspacePipelines(workspaceId, visible);
  const latest = runs[0];
  if (!visible || !latest) return null;
  const badge = workspaceBadgeFor(latest);
  return (
    <WorkspaceRowBadge
      icon={badge.icon}
      label={badge.label}
      tone={badge.tone}
      accessibilityLabel={`Role Pipeline ${MODE_LABELS[latest.mode]}: ${STATUS_LABELS[latest.status]}`}
    />
  );
}
