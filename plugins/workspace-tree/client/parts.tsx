import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useRef } from "react";
import { Pressable, Text, View } from "react-native";
import { projectAccentIndex, projectMonogram, rollupSummary, type Indicator, type Rollup } from "../shared/tree-model";
import { indicatorColor, MONOGRAM_PALETTE, type RowMetrics } from "./theme";

export type Theme = PluginTheme;
export type Metrics = RowMetrics;

export function StatusDot({ theme, indicator, size = 7 }: { theme: Theme; indicator: Indicator | null; size?: number }) {
  return (
    <View
      style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: indicatorColor(theme, indicator) }}
    />
  );
}

export function Chip({ theme, label, color, icon }: { theme: Theme; label: string; color?: string; icon?: string }) {
  const tint = color ?? theme.colors.foregroundMuted;
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 3,
        paddingHorizontal: 5,
        borderRadius: 4,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
        flexShrink: 1,
        minWidth: 0,
      }}
    >
      {icon ? <Icon name={icon} size={9} color={tint} /> : null}
      <Text numberOfLines={1} style={{ flexShrink: 1, color: tint, fontSize: 10, lineHeight: 14 }}>
        {label}
      </Text>
    </View>
  );
}

/** Descendant count shown on a collapsed parent, tinted by the most urgent hidden descendant. */
export function CollapsedPill({
  theme,
  count,
  rollup,
  containsActive,
}: {
  theme: Theme;
  count: number;
  rollup: Rollup;
  containsActive: boolean;
}) {
  const summary = rollupSummary(rollup);
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        paddingHorizontal: 6,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: containsActive ? theme.colors.accent : theme.colors.border,
        backgroundColor: theme.colors.surface1,
      }}
      accessibilityLabel={`${count} hidden${summary ? `, ${summary}` : ""}${containsActive ? ", contains the open workspace" : ""}`}
    >
      {rollup.top !== null && rollup.top !== "done" ? <StatusDot theme={theme} indicator={rollup.top} size={6} /> : null}
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 10, lineHeight: 14 }}>
        {summary ? `${count} · ${summary}` : String(count)}
      </Text>
    </View>
  );
}

/**
 * Forwards hover to a parent and sends a final hover-out if the pressable unmounts while hovered;
 * React Native resets pressability on unmount without emitting `onHoverOut`, which would otherwise
 * leave the parent stuck in its hovered state.
 */
export function useHoverRelay(onHoverIn?: () => void, onHoverOut?: () => void) {
  const hovered = useRef(false);
  const latestOut = useRef(onHoverOut);
  latestOut.current = onHoverOut;
  useEffect(
    () => () => {
      if (hovered.current) {
        hovered.current = false;
        latestOut.current?.();
      }
    },
    [],
  );
  const handleIn = useCallback(() => {
    hovered.current = true;
    onHoverIn?.();
  }, [onHoverIn]);
  const handleOut = useCallback(() => {
    hovered.current = false;
    latestOut.current?.();
  }, []);
  return { onHoverIn: handleIn, onHoverOut: handleOut };
}

export function IconButton({
  theme,
  metrics,
  icon,
  label,
  onPress,
  size = 14,
  color,
  disabled,
  onHoverIn,
  onHoverOut,
}: {
  theme: Theme;
  metrics: Metrics;
  icon: string;
  label: string;
  onPress(): void;
  size?: number;
  color?: string;
  disabled?: boolean;
  /** Lets a parent row keep its hover state while the pointer is on the button. */
  onHoverIn?(): void;
  onHoverOut?(): void;
}) {
  const hoverRelay = useHoverRelay(onHoverIn, onHoverOut);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      hitSlop={metrics.hitSlop}
      onPress={(event) => {
        // Defense in depth: never let a button press bubble into a surrounding row handler.
        event?.stopPropagation?.();
        onPress();
      }}
      {...hoverRelay}
      style={({ pressed }) => ({
        minWidth: metrics.touchTarget,
        minHeight: metrics.touchTarget,
        alignItems: "center",
        justifyContent: "center",
        padding: 4,
        borderRadius: 4,
        opacity: disabled ? 0.4 : 1,
        backgroundColor: pressed ? theme.colors.surface2 : "transparent",
      })}
    >
      <Icon name={icon} size={size} color={color ?? theme.colors.foregroundMuted} />
    </Pressable>
  );
}

/** Rounded two-letter project badge with a stable tint per project. */
export function ProjectMonogram({ name, colorKey, size = 16 }: { name: string; colorKey: string; size?: number }) {
  const tint = MONOGRAM_PALETTE[projectAccentIndex(colorKey, MONOGRAM_PALETTE.length)]!;
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        width: size,
        height: size,
        borderRadius: 4,
        alignItems: "center",
        justifyContent: "center",
        backgroundColor: tint.background,
      }}
    >
      <Text
        numberOfLines={1}
        style={{ color: tint.foreground, fontSize: Math.round(size * 0.5), lineHeight: size, fontWeight: "700" }}
      >
        {projectMonogram(name)}
      </Text>
    </View>
  );
}

/** Soft, borderless label chip for meta lines. */
export function SoftChip({ theme, label }: { theme: Theme; label: string }) {
  return (
    <View style={{ paddingHorizontal: 5, borderRadius: 4, backgroundColor: theme.colors.surface1, flexShrink: 1, minWidth: 0, maxWidth: 72 }}>
      <Text numberOfLines={1} style={{ color: theme.colors.foregroundMuted, fontSize: 10, lineHeight: 15 }}>
        {label}
      </Text>
    </View>
  );
}

export function IndentGuides({ theme, count, step }: { theme: Theme; count: number; step: number }) {
  if (count <= 0) return null;
  return (
    <View style={{ flexDirection: "row", alignSelf: "stretch" }}>
      {Array.from({ length: count }, (_, index) => (
        <View key={index} style={{ width: step, alignItems: "center" }}>
          <View style={{ width: 1, flex: 1, backgroundColor: theme.colors.border, opacity: 0.6 }} />
        </View>
      ))}
    </View>
  );
}

export function EmptyText({ theme, metrics, text }: { theme: Theme; metrics: Metrics; text: string }) {
  return (
    <Text
      style={{
        color: theme.colors.foregroundMuted,
        fontSize: metrics.secondarySize,
        paddingHorizontal: metrics.paddingHorizontal,
        paddingVertical: 12,
      }}
    >
      {text}
    </Text>
  );
}
