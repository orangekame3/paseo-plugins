import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { ActivityIndicator, Pressable, Text, View } from "react-native";

// Named aliases keep generic arguments capitalized for the mobile-compatibility audit.
type Flag = boolean;

/** A translucent wash of a `#rgb` or `#rrggbb` color. Undefined for other formats. */
export function tint(color: string, alpha: number): string | undefined {
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(color);
  const hex = short ? `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}` : color;
  const match = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!match) return undefined;
  const value = Math.round(Math.min(1, Math.max(0, alpha)) * 255)
    .toString(16)
    .padStart(2, "0");
  return `#${match[1]}${value}`;
}

export type ButtonVariant = "primary" | "secondary" | "ghost";

export function ActionButton({
  label,
  icon,
  theme,
  onPress,
  variant = "secondary",
  disabled = false,
  busy = false,
  compact = false,
  accessibilityLabel,
}: {
  label: string;
  icon?: string;
  theme: PluginTheme;
  onPress(): void;
  variant?: ButtonVariant;
  disabled?: Flag;
  busy?: Flag;
  compact?: Flag;
  accessibilityLabel?: string;
}) {
  const colors = theme.colors;
  const palette =
    variant === "primary"
      ? { background: colors.accent, text: colors.accentForeground, border: colors.accent }
      : variant === "ghost"
        ? { background: "transparent", text: colors.foregroundMuted, border: "transparent" }
        : { background: colors.surface2, text: colors.foreground, border: colors.border };
  const inactive = disabled || busy;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ disabled: inactive, busy }}
      disabled={inactive}
      onPress={onPress}
      hitSlop={4}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 6,
        minHeight: compact ? 28 : 32,
        paddingHorizontal: compact ? 10 : 12,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: palette.border,
        backgroundColor: palette.background,
        opacity: inactive ? 0.55 : pressed ? 0.8 : 1,
      })}
    >
      {busy ? (
        <ActivityIndicator size="small" color={palette.text} />
      ) : icon ? (
        <Icon name={icon} size={14} color={palette.text} />
      ) : null}
      {label ? (
        <Text numberOfLines={1} style={{ color: palette.text, fontSize: 13, fontWeight: "500" }}>
          {label}
        </Text>
      ) : null}
    </Pressable>
  );
}

export type BadgeTone = "success" | "accent" | "muted" | "warning";

export function Badge({ label, tone, theme, icon }: { label: string; tone: BadgeTone; theme: PluginTheme; icon?: string }) {
  const colors = theme.colors;
  const color =
    tone === "success"
      ? colors.statusSuccess
      : tone === "accent"
        ? colors.accent
        : tone === "warning"
          ? colors.statusWarning
          : colors.foregroundMuted;
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        paddingHorizontal: 6,
        paddingVertical: 2,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: tint(color, 0.45) ?? colors.border,
        backgroundColor: tint(color, 0.12) ?? colors.surface2,
      }}
    >
      {icon ? <Icon name={icon} size={11} color={color} /> : null}
      <Text numberOfLines={1} style={{ color, fontSize: 11, fontWeight: "600" }}>
        {label}
      </Text>
    </View>
  );
}

export function FilterChip({
  label,
  count,
  active,
  theme,
  onPress,
}: {
  label: string;
  count: number;
  active: Flag;
  theme: PluginTheme;
  onPress(): void;
}) {
  const colors = theme.colors;
  return (
    <Pressable
      accessibilityRole="tab"
      accessibilityState={{ selected: active }}
      accessibilityLabel={`${label}, ${count} repositories`}
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        paddingHorizontal: 10,
        paddingVertical: 5,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: active ? colors.accent : colors.border,
        backgroundColor: active ? (tint(colors.accent, 0.14) ?? colors.surface2) : colors.surface1,
        opacity: pressed ? 0.8 : 1,
      })}
    >
      <Text style={{ color: active ? colors.accent : colors.foreground, fontSize: 12, fontWeight: "600" }}>{label}</Text>
      <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{count}</Text>
    </Pressable>
  );
}
