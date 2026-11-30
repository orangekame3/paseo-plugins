import { useWorkspace, type PluginButtonContentProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useMemo } from "react";
import { Pressable, Text, View } from "react-native";
import { formatPlatform, toneColor, useHostDisplay } from "./host-display";

export type HostPopoverProps = PluginButtonContentProps & {
  onOpenSettings(): void;
};

export function HostPopover({ theme, layout, host, workspaceId, close, onOpenSettings }: HostPopoverProps) {
  const display = useHostDisplay(host.label);
  const workspaceName = useWorkspace(workspaceId, (workspace) => workspace.title || workspace.name);
  const directory = useWorkspace(workspaceId, (workspace) => workspace.directory);
  const accent = toneColor(display.tone, theme.colors);

  const styles = useMemo(
    () => ({
      root: {
        gap: 12,
        padding: layout.compact ? 16 : 14,
        minWidth: layout.compact ? undefined : 300,
        maxWidth: layout.compact ? undefined : 380,
        backgroundColor: theme.colors.surface0,
      },
      header: { flexDirection: "row" as const, alignItems: "center" as const, gap: 10 },
      iconWrap: {
        width: 32,
        height: 32,
        borderRadius: 8,
        alignItems: "center" as const,
        justifyContent: "center" as const,
        backgroundColor: theme.colors.surface2,
      },
      title: { color: theme.colors.foreground, fontSize: 15, fontWeight: "600" as const },
      subtitle: { color: theme.colors.foregroundMuted, fontSize: 12 },
      section: {
        gap: 6,
        paddingTop: 10,
        borderTopWidth: 1,
        borderTopColor: theme.colors.border,
      },
      row: { flexDirection: "row" as const, gap: 8 },
      key: { color: theme.colors.foregroundMuted, fontSize: 12, width: 76 },
      value: { color: theme.colors.foreground, fontSize: 12, flex: 1, flexShrink: 1 },
      button: {
        alignSelf: "flex-start" as const,
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 6,
        paddingVertical: 6,
        paddingHorizontal: 10,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
      },
      buttonText: { color: theme.colors.foreground, fontSize: 12 },
    }),
    [theme, layout.compact],
  );

  const identity = display.identity;
  const rows: [string, string][] = [
    ["Hostname", identity?.hostname || "Loading..."],
    ["System", formatPlatform(identity) || "-"],
    ["User", identity?.username || "-"],
    ["Paseo host", host.label],
  ];
  const workspaceRows: [string, string][] = [
    ["Name", workspaceName ?? "-"],
    ["Directory", directory ?? "-"],
  ];

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <View style={styles.iconWrap}>
          <Icon name={display.icon} size={18} color={accent} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={styles.title} numberOfLines={1}>
            {display.label}
          </Text>
          <Text style={styles.subtitle}>This workspace runs on this Paseo server</Text>
        </View>
      </View>

      <View style={styles.section}>
        {rows.map(([key, value]) => (
          <View key={key} style={styles.row}>
            <Text style={styles.key}>{key}</Text>
            <Text style={styles.value} selectable>
              {value}
            </Text>
          </View>
        ))}
      </View>

      <View style={styles.section}>
        {workspaceRows.map(([key, value]) => (
          <View key={key} style={styles.row}>
            <Text style={styles.key}>{key}</Text>
            <Text style={styles.value} selectable>
              {value}
            </Text>
          </View>
        ))}
      </View>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Open Host Indicator settings"
        style={({ pressed }) => [styles.button, pressed ? { opacity: 0.7 } : null]}
        onPress={() => {
          close();
          onOpenSettings();
        }}
      >
        <Icon name="Settings" size={14} color={theme.colors.foregroundMuted} />
        <Text style={styles.buttonText}>Host Indicator settings</Text>
      </Pressable>
    </View>
  );
}
