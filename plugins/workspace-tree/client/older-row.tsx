import { Icon } from "@getpaseo/plugin/client/ui";
import { memo } from "react";
import { Pressable, Text } from "react-native";
import type { OlderRow } from "../shared/tree-model";
import type { Metrics, Theme } from "./parts";

export interface OlderToggleProps {
  theme: Theme;
  metrics: Metrics;
  row: OlderRow;
  onToggle(projectKey: string): void;
}

/** Subtle disclosure row that folds a project's idle root trees. */
export const OlderToggle = memo(function OlderToggle({ theme, metrics, row, onToggle }: OlderToggleProps) {
  const idle = `idle for more than ${row.days} day${row.days === 1 ? "" : "s"}`;
  const extra = row.workspaceCount > row.count ? ` (${row.workspaceCount} workspaces)` : "";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${row.expanded ? "Hide" : "Show"} ${row.count} older workspace tree${row.count === 1 ? "" : "s"}${extra}, ${idle}`}
      accessibilityState={{ expanded: row.expanded }}
      hitSlop={metrics.hitSlop}
      onPress={() => onToggle(row.projectKey)}
      style={({ pressed, hovered }: { pressed: boolean; hovered?: boolean }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        minHeight: metrics.minHeight - 4,
        marginHorizontal: 6,
        marginTop: 2,
        paddingHorizontal: metrics.rowPaddingHorizontal,
        borderRadius: 6,
        backgroundColor: pressed ? theme.colors.surface2 : hovered ? theme.colors.surface1 : "transparent",
      })}
    >
      <Icon
        name={row.expanded ? "ChevronDown" : "ChevronRight"}
        size={metrics.iconSize - 3}
        color={theme.colors.foregroundMuted}
      />
      <Icon name="Archive" size={metrics.iconSize - 3} color={theme.colors.foregroundMuted} />
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: metrics.metaSize, lineHeight: metrics.metaLineHeight }}>
        {`Older (${row.count})`}
      </Text>
      <Text
        numberOfLines={1}
        style={{
          flexShrink: 1,
          color: theme.colors.foregroundMuted,
          fontSize: 10,
          lineHeight: metrics.metaLineHeight,
          opacity: 0.8,
        }}
      >
        {`idle ${row.days}d+`}
      </Text>
    </Pressable>
  );
});
