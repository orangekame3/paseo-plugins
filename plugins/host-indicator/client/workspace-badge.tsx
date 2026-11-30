import type { PluginWorkspaceRowBadgeItemProps } from "@getpaseo/plugin/client";
import { WorkspaceRowBadge } from "@getpaseo/plugin/client/ui";
import { useHostDisplay } from "./host-display";

export function HostWorkspaceBadge({ host }: PluginWorkspaceRowBadgeItemProps) {
  const display = useHostDisplay(host.label);
  if (!display.showSidebarBadge) return null;
  const hostname = display.identity?.hostname;
  const detail = hostname && hostname !== display.label ? ` (${hostname})` : "";
  return (
    <WorkspaceRowBadge
      icon={display.icon}
      label={display.label}
      tone={display.tone}
      accessibilityLabel={`Runs on ${display.label}${detail}`}
    />
  );
}
