import { useSettings, useWorkspace, type PluginWorkspaceRowBadgeItemProps, type WorkspaceRef } from "@getpaseo/plugin/client";
import { WorkspaceRowBadge } from "@getpaseo/plugin/client/ui";
import { useMemo } from "react";
import { DEFAULT_SETTINGS, workspaceTreeSettings } from "../shared/settings";
import { formatHierarchyBadge, resolveTitle, summarizeChildren, type ChildSummary } from "../shared/tree-model";
import { useTreeStructure } from "./structure";

function Badge({ parentTitle, summary }: { parentTitle?: string | null; summary: ChildSummary }) {
  const content = formatHierarchyBadge({ parentTitle, childCount: summary.childCount, rollup: summary.rollup });
  if (!content) return null;
  return (
    <WorkspaceRowBadge
      icon={content.icon}
      label={content.label}
      tone={content.tone}
      accessibilityLabel={content.accessibilityLabel}
    />
  );
}

function ChildBadge({ parentRef, summary }: { parentRef: WorkspaceRef; summary: ChildSummary }) {
  // Null when the parent is archived or not loaded on this client.
  const parentTitle = useWorkspace(parentRef, (workspace) => resolveTitle(workspace.title, workspace.name));
  return <Badge parentTitle={parentTitle} summary={summary} />;
}

export function HierarchyBadge({ workspaceId, host }: PluginWorkspaceRowBadgeItemProps) {
  const settings = useSettings(workspaceTreeSettings);
  const values = settings.status === "ready" ? settings.values : DEFAULT_SETTINGS;
  const self = useWorkspace(workspaceId, (workspace) => ({
    key: workspace.ref.key,
    parentWorkspace: workspace.parentWorkspace,
  }));
  const structure = useTreeStructure({ sortOrder: "name", hostId: host.id });
  const key = self?.key ?? null;
  const summary = useMemo(
    () =>
      key === null
        ? null
        : summarizeChildren(structure.entries, key, values.showBackgroundWorkspaces),
    [structure, key, values.showBackgroundWorkspaces],
  );

  if (!values.showDefaultSidebarBadges || !self || !summary) return null;
  if (self.parentWorkspace) return <ChildBadge parentRef={self.parentWorkspace} summary={summary} />;
  return <Badge summary={summary} />;
}
