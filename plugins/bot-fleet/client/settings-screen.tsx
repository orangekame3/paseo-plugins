import { useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { Text, View } from "react-native";
import { botFleetSettings, MAX_SIDEBAR_BOT_CHOICES, type BotFleetSettingsValues } from "../shared/settings";

const MAX_OPTIONS = MAX_SIDEBAR_BOT_CHOICES.map((count) => ({
  value: String(count),
  label: count === 0 ? "None" : `${count} bots`,
}));

export function BotFleetSettingsScreen({ theme }: PluginSurfaceProps) {
  const settings = useSettings(botFleetSettings);
  const muted = { color: theme.colors.foregroundMuted, fontSize: 13 };

  if (settings.status === "loading") {
    return (
      <View style={{ gap: 16 }}>
        <Text style={muted}>Loading settings...</Text>
      </View>
    );
  }

  if (settings.status === "error") {
    return (
      <View style={{ gap: 16 }}>
        <SettingsSection title="Display">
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
      <View style={{ gap: 16 }}>
        <SettingsSection title="Display">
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
  const update = (patch: Partial<BotFleetSettingsValues>) => {
    void settings.save({ ...values, ...patch }, revision);
  };

  // Keep a stored value outside the preset list selectable instead of silently remapping it.
  const maxValue = String(values.maxSidebarBots);
  const maxOptions = MAX_OPTIONS.some((option) => option.value === maxValue)
    ? MAX_OPTIONS
    : [...MAX_OPTIONS, { value: maxValue, label: `${values.maxSidebarBots} bots` }];

  return (
    <View style={{ gap: 16 }}>
      <SettingsSection title="Sidebar">
        <SettingsCard>
          <SettingsSwitch
            label="Show bots in sidebar"
            hint="Lists the agents that need you most under the Bot Fleet row."
            value={values.showSidebarBots}
            disabled={settings.saving}
            onValueChange={(value) => update({ showSidebarBots: value })}
          />
          <SettingsSelect
            label="Sidebar bots"
            hint="How many agents to list under the Bot Fleet row."
            value={maxValue}
            options={maxOptions}
            disabled={settings.saving || !values.showSidebarBots}
            onValueChange={(value) => {
              const parsed = Number.parseInt(value, 10);
              if (Number.isInteger(parsed)) update({ maxSidebarBots: Math.min(10, Math.max(0, parsed)) });
            }}
          />
          <SettingsSwitch
            label="Hide idle bots in sidebar"
            hint="Only agents that need you, failed, or are working appear in the sidebar list."
            value={values.hideIdleInSidebar}
            disabled={settings.saving || !values.showSidebarBots}
            onValueChange={(value) => update({ hideIdleInSidebar: value })}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Workspaces">
        <SettingsCard>
          <SettingsSwitch
            label="Show workspace status badges"
            hint="Adds the most urgent agent status to each workspace row."
            value={values.showWorkspaceBadges}
            disabled={settings.saving}
            onValueChange={(value) => update({ showWorkspaceBadges: value })}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Agents">
        <SettingsCard>
          <SettingsSwitch
            label="Include background agents"
            hint="Also track helper agents that Paseo hides from tabs and lists."
            error={settings.saveError}
            value={values.includeBackgroundAgents}
            disabled={settings.saving}
            onValueChange={(value) => update({ includeBackgroundAgents: value })}
          />
        </SettingsCard>
      </SettingsSection>

      <Text style={muted}>
        Settings are stored on this host and shared by its clients. Permission requests are only answered when you
        press Approve or Deny.
      </Text>
    </View>
  );
}
