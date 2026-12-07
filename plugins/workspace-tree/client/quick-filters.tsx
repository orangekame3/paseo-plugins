import { Icon } from "@getpaseo/plugin/client/ui";
import { memo } from "react";
import { Pressable, Text, View } from "react-native";
import { QUICK_FILTERS, type QuickFilter } from "../shared/tree-model";
import type { Metrics, Theme } from "./parts";

const FILTER_LABEL: Record<QuickFilter, string> = {
  all: "All",
  active: "Active",
  attention: "Attention",
  worktrees: "Worktrees",
};

const FILTER_ICON: Record<QuickFilter, string> = {
  all: "List",
  active: "Activity",
  attention: "CircleAlert",
  worktrees: "GitBranch",
};

const FILTER_HINT: Record<QuickFilter, string> = {
  all: "all workspaces",
  active: "running, waiting, pinned, open, or recently used workspaces",
  attention: "workspaces that need input or attention, or failed",
  worktrees: "worktree workspaces",
};

export interface QuickFilterBarProps {
  theme: Theme;
  metrics: Metrics;
  compact: boolean;
  value: QuickFilter;
  counts: Readonly<Record<QuickFilter, number>>;
  onChange(filter: QuickFilter): void;
}

/** A wrapping row of chips under the search field; each shows its live count. */
export const QuickFilterBar = memo(function QuickFilterBar({
  theme,
  metrics,
  compact,
  value,
  counts,
  onChange,
}: QuickFilterBarProps) {
  return (
    <View
      style={{ flexDirection: "row", flexWrap: "wrap", gap: 4, paddingHorizontal: 8, paddingBottom: 6 }}
    >
      {QUICK_FILTERS.map((filter) => {
        const selected = filter === value;
        const count = counts[filter];
        // Attention lights up only when something actually needs a look.
        const urgent = filter === "attention" && count > 0;
        const tint = selected ? theme.colors.foreground : urgent ? theme.colors.statusWarning : theme.colors.foregroundMuted;
        return (
          <Pressable
            key={filter}
            accessibilityRole="button"
            accessibilityLabel={`Show ${FILTER_HINT[filter]}, ${count}`}
            accessibilityState={{ selected }}
            hitSlop={compact ? 4 : 2}
            onPress={() => onChange(filter)}
            style={({ pressed }) => ({
              flexDirection: "row",
              alignItems: "center",
              gap: 4,
              minHeight: compact ? 30 : 22,
              paddingHorizontal: compact ? 10 : 7,
              borderRadius: 999,
              borderWidth: 1,
              borderColor: selected ? theme.colors.accent : theme.colors.border,
              backgroundColor: selected || pressed ? theme.colors.surface2 : "transparent",
            })}
          >
            <Icon name={FILTER_ICON[filter]} size={10} color={tint} />
            <Text style={{ color: tint, fontSize: metrics.secondarySize, lineHeight: 14, fontWeight: selected ? "600" : "400" }}>
              {FILTER_LABEL[filter]}
            </Text>
            <Text style={{ color: selected ? theme.colors.foregroundMuted : tint, fontSize: 10, lineHeight: 14 }}>
              {count}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
});
