import { useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsCard, SettingsRow, SettingsSection, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { useMemo } from "react";
import { Pressable, Text, View } from "react-native";
import { formatContextLabel, type ContextInfo } from "../shared/context-format";
import { appearanceOf } from "../shared/project-color";
import {
  clampLabelLength,
  MAX_LABEL_LENGTH,
  MIN_LABEL_LENGTH,
  workspaceContextSettings,
  type WorkspaceContextSettingsValues,
} from "../shared/settings";
import { ProjectSwatch, swatchIdentity } from "./project-icon";

const LENGTH_STEP = 4;
const LENGTH_PRESETS = [24, 32, 48, 64, 80] as const;

const SAMPLES: readonly ContextInfo[] = [
  {
    projectName: "paseo-plugins",
    workspaceName: "feat-workspace-context",
    branch: "feat/workspace-context-indicator",
    directory: "~/src/paseo-plugins-worktrees/feat-workspace-context",
  },
  { projectName: "dotfiles", workspaceName: "dotfiles", branch: "main", directory: "~/src/dotfiles" },
];

export function WorkspaceContextSettingsScreen({ theme }: PluginSurfaceProps) {
  const settings = useSettings(workspaceContextSettings);
  const appearance = appearanceOf(theme.colors.surface0);

  const styles = useMemo(
    () => ({
      container: { gap: 16 },
      muted: { color: theme.colors.foregroundMuted, fontSize: 13 },
      previewList: { gap: 8, paddingVertical: 4 },
      pill: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 6,
        alignSelf: "flex-start" as const,
        paddingVertical: 4,
        paddingHorizontal: 8,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
      },
      pillText: { color: theme.colors.foreground, fontSize: 12 },
      stepper: { flexDirection: "row" as const, alignItems: "center" as const, gap: 8, paddingVertical: 4 },
      stepButton: {
        minWidth: 32,
        paddingVertical: 4,
        paddingHorizontal: 10,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
        alignItems: "center" as const,
      },
      stepText: { color: theme.colors.foreground, fontSize: 14, fontWeight: "600" as const },
      value: { color: theme.colors.foreground, fontSize: 14, minWidth: 28, textAlign: "center" as const },
      chips: { flexDirection: "row" as const, flexWrap: "wrap" as const, gap: 8, paddingVertical: 4 },
      chip: { paddingVertical: 4, paddingHorizontal: 10, borderRadius: 999, borderWidth: 1 },
      chipText: { fontSize: 12 },
    }),
    [theme],
  );

  if (settings.status === "loading") {
    return (
      <View style={styles.container}>
        <Text style={styles.muted}>Loading settings...</Text>
      </View>
    );
  }

  if (settings.status === "error") {
    return (
      <View style={styles.container}>
        <SettingsSection title="Workspace Context">
          <SettingsCard>
            <SettingsRow label="Could not load settings" error={settings.error} />
            <SettingsAction label="Try again" actionLabel="Reload" onPress={() => void settings.reload()} />
          </SettingsCard>
        </SettingsSection>
      </View>
    );
  }

  if (settings.status === "invalid") {
    return (
      <View style={styles.container}>
        <SettingsSection title="Workspace Context">
          <SettingsCard>
            <SettingsRow label="Stored settings are invalid" error={settings.error} />
            <SettingsAction
              label="Restore defaults"
              hint="Replaces the stored settings with the defaults."
              error={settings.saveError}
              actionLabel="Reset"
              disabled={settings.saving}
              onPress={() => void settings.reset()}
            />
          </SettingsCard>
        </SettingsSection>
      </View>
    );
  }

  const values = settings.values;
  const revision = settings.revision;
  const update = (patch: Partial<WorkspaceContextSettingsValues>) => {
    void settings.save({ ...values, ...patch }, revision);
  };
  const setLength = (next: number) => {
    const clamped = clampLabelLength(next);
    if (clamped !== values.maxLabelLength) update({ maxLabelLength: clamped });
  };

  return (
    <View style={styles.container}>
      <SettingsSection title="Preview">
        <SettingsCard>
          <SettingsRow label="Label" hint="How the context reads in the workspace header and above the composer.">
            <View style={styles.previewList}>
              {SAMPLES.map((sample) => {
                const swatch = swatchIdentity(sample);
                return (
                  <View key={sample.projectName} style={styles.pill}>
                    <ProjectSwatch colorKey={swatch.key} initial={swatch.initial} size={14} appearance={appearance} />
                    <Text style={styles.pillText} numberOfLines={1}>
                      {formatContextLabel(sample, values)}
                    </Text>
                  </View>
                );
              })}
            </View>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Display">
        <SettingsCard>
          <SettingsSwitch
            label="Show in workspace header"
            hint="Adds a context button with the project color to the top bar of every workspace."
            value={values.showHeaderButton}
            disabled={settings.saving}
            onValueChange={(value) => update({ showHeaderButton: value })}
          />
          <SettingsSwitch
            label="Show above composer"
            hint="Shows the context pill above each agent's prompt input, beside Tasks and Subagents."
            value={values.showComposerPill}
            disabled={settings.saving}
            onValueChange={(value) => update({ showComposerPill: value })}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Label">
        <SettingsCard>
          <SettingsSwitch
            label="Include workspace name"
            hint="Adds the workspace name when it differs from the project name and the branch."
            value={values.showWorkspaceName}
            disabled={settings.saving}
            onValueChange={(value) => update({ showWorkspaceName: value })}
          />
          <SettingsSwitch
            label="Include branch"
            hint="Adds @ branch when the workspace is on a Git branch."
            value={values.showBranch}
            disabled={settings.saving}
            onValueChange={(value) => update({ showBranch: value })}
          />
          <SettingsRow
            label="Maximum label length"
            hint={`${MIN_LABEL_LENGTH} to ${MAX_LABEL_LENGTH} characters. Longer labels shorten the workspace name first, then the project and branch.`}
            error={settings.saveError}
          >
            <View style={styles.stepper}>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Shorter labels"
                disabled={settings.saving || values.maxLabelLength <= MIN_LABEL_LENGTH}
                style={({ pressed }) => [styles.stepButton, pressed ? { opacity: 0.7 } : null]}
                onPress={() => setLength(values.maxLabelLength - LENGTH_STEP)}
              >
                <Text style={styles.stepText}>−</Text>
              </Pressable>
              <Text style={styles.value}>{values.maxLabelLength}</Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Longer labels"
                disabled={settings.saving || values.maxLabelLength >= MAX_LABEL_LENGTH}
                style={({ pressed }) => [styles.stepButton, pressed ? { opacity: 0.7 } : null]}
                onPress={() => setLength(values.maxLabelLength + LENGTH_STEP)}
              >
                <Text style={styles.stepText}>+</Text>
              </Pressable>
            </View>
            <View style={styles.chips}>
              {LENGTH_PRESETS.map((preset) => {
                const selected = values.maxLabelLength === preset;
                return (
                  <Pressable
                    key={preset}
                    accessibilityRole="button"
                    accessibilityState={{ selected, disabled: settings.saving }}
                    accessibilityLabel={`${preset} characters`}
                    disabled={settings.saving}
                    style={[
                      styles.chip,
                      {
                        borderColor: selected ? theme.colors.accent : theme.colors.border,
                        backgroundColor: selected ? theme.colors.surface2 : theme.colors.surface1,
                      },
                    ]}
                    onPress={() => setLength(preset)}
                  >
                    <Text
                      style={[
                        styles.chipText,
                        { color: selected ? theme.colors.foreground : theme.colors.foregroundMuted },
                      ]}
                    >
                      {preset}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>

      <Text style={styles.muted}>
        Each project gets a fixed color picked from its name, so the same project looks the same on every client.
        Settings are stored on this host and shared by every client connected to it.
      </Text>
    </View>
  );
}
