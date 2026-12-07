import type { PluginSurfaceProps } from "@getpaseo/plugin/client";
import { Icon, SettingsAction, SettingsCard, SettingsSection, SettingsSelect, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import type { HostMode, RoleMode, SortOrder, WorkspaceTreeSettingsValues } from "../shared/settings";

type OlderDays = WorkspaceTreeSettingsValues["collapseOlderAfterDays"];
import { useTreeSettings } from "./use-tree-settings";

const SORT_OPTIONS: readonly { label: string; value: SortOrder }[] = [
  { label: "Recent activity", value: "recent" },
  { label: "Created", value: "created" },
  { label: "Name", value: "name" },
];

const HOST_OPTIONS: readonly { label: string; value: HostMode }[] = [
  { label: "When several hosts are configured", value: "multi" },
  { label: "Always", value: "always" },
  { label: "Never", value: "never" },
];

// SettingsSelect values are strings; map back to the numeric setting.
const OLDER_OPTIONS: readonly { label: string; value: `${OlderDays}` }[] = [
  { label: "Never", value: "0" },
  { label: "After 1 day", value: "1" },
  { label: "After 3 days", value: "3" },
  { label: "After 7 days", value: "7" },
];

const ROLE_OPTIONS: readonly { label: string; value: RoleMode }[] = [
  { label: "Working or waiting agents", value: "active" },
  { label: "All open agents", value: "all" },
  { label: "Never", value: "never" },
];

export function WorkspaceTreeSettingsScreen({ theme }: PluginSurfaceProps) {
  const { ready, values, update } = useTreeSettings();
  const set = <Key extends keyof WorkspaceTreeSettingsValues>(key: Key, value: WorkspaceTreeSettingsValues[Key]) =>
    update((current) => ({ ...current, [key]: value }));
  const collapsedCount = values.collapsedProjectKeys.length + values.collapsedWorkspaceKeys.length;
  const expandedOlderCount = values.expandedOlderProjectKeys.length;

  return (
    <View style={{ gap: 16 }}>
      <View
        style={{
          flexDirection: "row",
          gap: 8,
          padding: 12,
          borderRadius: 8,
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface1,
        }}
      >
        <Icon name="Info" size={14} color={theme.colors.foregroundMuted} />
        <Text style={{ flex: 1, color: theme.colors.foregroundMuted, fontSize: 13, lineHeight: 18 }}>
          To use the tree, select Workspace Tree under Settings › Sidebar › Sidebar view. The hierarchy badges below
          work in the default sidebar too.
        </Text>
      </View>

      <SettingsSection title="Workspace tree">
        <SettingsCard>
          <SettingsSelect
            label="Sort workspaces by"
            hint="Applies to roots and to children under each parent."
            value={values.sortOrder}
            options={SORT_OPTIONS}
            onValueChange={(value) => set("sortOrder", value)}
            disabled={!ready}
          />
          <SettingsSelect
            label="Fold older workspaces"
            hint="Root trees with no activity for this long, and none pinned, open, running, or waiting, move under an Older row in each project. Search still finds them."
            value={String(values.collapseOlderAfterDays) as `${OlderDays}`}
            options={OLDER_OPTIONS}
            onValueChange={(value) => set("collapseOlderAfterDays", Number(value) as OlderDays)}
            disabled={!ready}
          />
          <SettingsSwitch
            label="Show branch names"
            value={values.showBranch}
            onValueChange={(value) => set("showBranch", value)}
            disabled={!ready}
          />
          <SettingsSwitch
            label="Show empty projects"
            hint="List projects that have no open workspaces."
            value={values.showEmptyProjects}
            onValueChange={(value) => set("showEmptyProjects", value)}
            disabled={!ready}
          />
          <SettingsSwitch
            label="Show background workspaces"
            hint="Include helper workspaces that Paseo hides from lists."
            value={values.showBackgroundWorkspaces}
            onValueChange={(value) => set("showBackgroundWorkspaces", value)}
            disabled={!ready}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Row details">
        <SettingsCard>
          <SettingsSwitch
            label="Show status label"
            hint="Needs input, Running, Failed, and similar. Done workspaces show no label."
            value={values.showStatusLabel}
            onValueChange={(value) => set("showStatusLabel", value)}
            disabled={!ready}
          />
          <SettingsSwitch
            label="Show diff stat"
            hint="Added and removed lines of uncommitted changes."
            value={values.showDiffStat}
            onValueChange={(value) => set("showDiffStat", value)}
            disabled={!ready}
          />
          <SettingsSwitch
            label="Show relative time"
            hint="Time since the last prompt, status change, or creation."
            value={values.showRelativeTime}
            onValueChange={(value) => set("showRelativeTime", value)}
            disabled={!ready}
          />
          <SettingsSwitch
            label="Show labels"
            hint="Up to two workspace labels, then a count."
            value={values.showLabels}
            onValueChange={(value) => set("showLabels", value)}
            disabled={!ready}
          />
          <SettingsSwitch
            label="Show workspace kind"
            hint="A small icon for worktree, checkout, or directory workspaces."
            value={values.showWorkspaceKind}
            onValueChange={(value) => set("showWorkspaceKind", value)}
            disabled={!ready}
          />
          <SettingsSelect
            label="Show host"
            hint="On project headers, and on pinned, search, and cross-project rows."
            value={values.showHost}
            options={HOST_OPTIONS}
            onValueChange={(value) => set("showHost", value)}
            disabled={!ready}
          />
          <SettingsSelect
            label="Show agent roles"
            hint="Role pills such as Implementer or Reviewer for the agents in each workspace. Tap a pill to open that agent."
            value={values.showAgentRoles}
            options={ROLE_OPTIONS}
            onValueChange={(value) => set("showAgentRoles", value)}
            disabled={!ready}
          />
          <SettingsSwitch
            label="Show row actions"
            hint="Pin and archive buttons on hover. On touch screens they appear on the open workspace or after a long press."
            value={values.showRowActions}
            onValueChange={(value) => set("showRowActions", value)}
            disabled={!ready}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Default sidebar">
        <SettingsCard>
          <SettingsSwitch
            label="Show hierarchy badges"
            hint="Adds a parent name or child count under workspace titles in the default sidebar."
            value={values.showDefaultSidebarBadges}
            onValueChange={(value) => set("showDefaultSidebarBadges", value)}
            disabled={!ready}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Collapse state">
        <SettingsCard>
          <SettingsAction
            label={collapsedCount > 0 ? `${collapsedCount} collapsed item${collapsedCount === 1 ? "" : "s"}` : "Nothing collapsed"}
            hint="Collapse state is stored on this device only."
            actionLabel="Expand all"
            onPress={() =>
              update((current) => ({ ...current, collapsedProjectKeys: [], collapsedWorkspaceKeys: [] }))
            }
            disabled={!ready || collapsedCount === 0}
          />
          <SettingsAction
            label={
              expandedOlderCount > 0
                ? `${expandedOlderCount} open Older section${expandedOlderCount === 1 ? "" : "s"}`
                : "All Older sections folded"
            }
            hint="Older sections start folded in each project."
            actionLabel="Fold all"
            onPress={() => update((current) => ({ ...current, expandedOlderProjectKeys: [] }))}
            disabled={!ready || expandedOlderCount === 0}
          />
        </SettingsCard>
      </SettingsSection>
    </View>
  );
}
