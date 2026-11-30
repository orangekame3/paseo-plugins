import { useWorkspace, type PluginButtonContentProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useMemo } from "react";
import { Pressable, Text, View } from "react-native";
import { EMPTY_CONTEXT, resolveProjectName, type ContextInfo } from "../shared/context-format";
import { appearanceOf } from "../shared/project-color";
import { ProjectSwatch, swatchIdentity } from "./project-icon";

export type ContextPopoverProps = PluginButtonContentProps & {
  onOpenSettings(): void;
};

/** Live context from the app's workspace cache, so a renamed workspace or new branch shows at once. */
function useWorkspaceContext(workspaceId: string): { info: ContextInfo; known: boolean } {
  const projectName = useWorkspace(workspaceId, (workspace) => workspace.projectDisplayName);
  const workspaceName = useWorkspace(workspaceId, (workspace) => workspace.title || workspace.name);
  const branch = useWorkspace(workspaceId, (workspace) => workspace.branch);
  const directory = useWorkspace(workspaceId, (workspace) => workspace.directory);
  const known = projectName !== null || directory !== null;
  const info: ContextInfo = known
    ? {
        projectName: projectName ?? "",
        workspaceName: workspaceName ?? "",
        branch: branch ?? "",
        directory: directory ?? "",
      }
    : EMPTY_CONTEXT;
  return { info, known };
}

export function ContextPopover({ theme, layout, host, workspaceId, close, onOpenSettings }: ContextPopoverProps) {
  const { info, known } = useWorkspaceContext(workspaceId);
  const projectName = resolveProjectName(info);
  const swatch = swatchIdentity(info);
  const appearance = appearanceOf(theme.colors.surface0);

  const styles = useMemo(
    () => ({
      root: {
        gap: 12,
        padding: layout.compact ? 16 : 14,
        minWidth: layout.compact ? undefined : 300,
        maxWidth: layout.compact ? undefined : 420,
        backgroundColor: theme.colors.surface0,
      },
      header: { flexDirection: "row" as const, alignItems: "center" as const, gap: 10 },
      title: { color: theme.colors.foreground, fontSize: 15, fontWeight: "600" as const },
      subtitle: { color: theme.colors.foregroundMuted, fontSize: 12 },
      section: {
        gap: 6,
        paddingTop: 10,
        borderTopWidth: 1,
        borderTopColor: theme.colors.border,
      },
      row: { flexDirection: "row" as const, gap: 8 },
      key: { color: theme.colors.foregroundMuted, fontSize: 12, width: 80 },
      value: { color: theme.colors.foreground, fontSize: 12, flex: 1, flexShrink: 1 },
      mono: { fontFamily: layout.platform === "ios" ? "Menlo" : "monospace" },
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
    [theme, layout.compact, layout.platform],
  );

  const rows: { key: string; value: string; mono?: boolean }[] = [
    { key: "Project", value: known ? projectName : "Loading..." },
    { key: "Workspace", value: info.workspaceName || "-" },
    { key: "Branch", value: info.branch || "Not a Git branch", mono: Boolean(info.branch) },
    { key: "Directory", value: info.directory || "-", mono: Boolean(info.directory) },
    { key: "Host", value: host.label || "-" },
  ];

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <ProjectSwatch colorKey={swatch.key} initial={swatch.initial} size={32} appearance={appearance} />
        <View style={{ flex: 1 }}>
          <Text style={styles.title} numberOfLines={1}>
            {known ? projectName : "Workspace"}
          </Text>
          <Text style={styles.subtitle} numberOfLines={1}>
            {info.branch ? `${info.workspaceName || projectName} @ ${info.branch}` : "You are working in this workspace"}
          </Text>
        </View>
      </View>

      <View style={styles.section}>
        {rows.map((row) => (
          <View key={row.key} style={styles.row}>
            <Text style={styles.key}>{row.key}</Text>
            <Text style={[styles.value, row.mono ? styles.mono : null]} selectable>
              {row.value}
            </Text>
          </View>
        ))}
      </View>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Configure Workspace Context"
        style={({ pressed }) => [styles.button, pressed ? { opacity: 0.7 } : null]}
        onPress={() => {
          close();
          onOpenSettings();
        }}
      >
        <Icon name="Settings" size={14} color={theme.colors.foregroundMuted} />
        <Text style={styles.buttonText}>Configure Workspace Context</Text>
      </Pressable>
    </View>
  );
}
