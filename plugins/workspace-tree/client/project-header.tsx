import type { ProjectRef } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { memo } from "react";
import { Pressable, Text, View } from "react-native";
import type { ProjectRow } from "../shared/tree-model";
import { IconButton, ProjectMonogram, StatusDot, type Metrics, type Theme } from "./parts";

export interface ProjectHeaderProps {
  theme: Theme;
  metrics: Metrics;
  row: ProjectRow;
  /** Null when the project is not in the app's project list; hides the new-workspace button. */
  projectRef: ProjectRef | null;
  hostLabel: string | null;
  /** First section with nothing above it: no divider. */
  first: boolean;
  onToggle(key: string): void;
  onOpenProject(ref: ProjectRef): void;
}

/** Section header: boundaries come from whitespace, a hairline, and the project monogram. */
export const ProjectHeader = memo(function ProjectHeader({
  theme,
  metrics,
  row,
  projectRef,
  hostLabel,
  first,
  onToggle,
  onOpenProject,
}: ProjectHeaderProps) {
  const counts = row.rootCount === row.totalCount ? String(row.totalCount) : `${row.rootCount}/${row.totalCount}`;
  const muted = { color: theme.colors.foregroundMuted, fontSize: metrics.metaSize, lineHeight: metrics.metaLineHeight };
  return (
    <View
      style={
        first
          ? { marginTop: 6 }
          : { marginTop: 14, paddingTop: 10, borderTopWidth: 1, borderTopColor: theme.colors.border }
      }
    >
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          minHeight: metrics.minHeight,
          marginHorizontal: 6,
          paddingHorizontal: 6,
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${row.collapsed ? "Expand" : "Collapse"} project ${row.title}, ${row.totalCount} workspaces`}
          accessibilityState={{ expanded: !row.collapsed }}
          hitSlop={metrics.hitSlop}
          onPress={() => onToggle(row.projectKey)}
          style={{ flex: 1, minWidth: 0, minHeight: metrics.minHeight, flexDirection: "row", alignItems: "center", gap: 7 }}
        >
          <Icon
            name={row.collapsed ? "ChevronRight" : "ChevronDown"}
            size={metrics.iconSize - 2}
            color={theme.colors.foregroundMuted}
          />
          <ProjectMonogram name={row.title} colorKey={row.projectKey} size={metrics.monogramSize} />
          <Text
            numberOfLines={1}
            style={{
              flexShrink: 1,
              color: theme.colors.foreground,
              fontSize: 12.5,
              lineHeight: metrics.titleLineHeight,
              fontWeight: "600",
            }}
          >
            {row.title}
          </Text>
          <Text style={muted}>{counts}</Text>
          {hostLabel ? (
            <View style={{ flexDirection: "row", alignItems: "center", gap: 3, flexShrink: 1, minWidth: 0 }}>
              <Icon name="Monitor" size={11} color={theme.colors.foregroundMuted} />
              <Text numberOfLines={1} style={{ ...muted, flexShrink: 1 }}>
                {hostLabel}
              </Text>
            </View>
          ) : null}
          {row.collapsed && row.rollup.top !== null && row.rollup.top !== "done" ? (
            <StatusDot theme={theme} indicator={row.rollup.top} size={6} />
          ) : null}
          {row.containsActive ? (
            <View
              accessibilityLabel="Contains the open workspace"
              style={{ width: 6, height: 6, borderRadius: 3, borderWidth: 1, borderColor: theme.colors.accent }}
            />
          ) : null}
        </Pressable>
        {projectRef ? (
          <IconButton
            theme={theme}
            metrics={metrics}
            icon="Plus"
            label={`New workspace in ${row.title}`}
            onPress={() => onOpenProject(projectRef)}
            size={metrics.iconSize - 1}
          />
        ) : null}
      </View>
    </View>
  );
});
