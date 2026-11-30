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
import { agentInboxSettings, MAX_SIDEBAR_ITEM_CHOICES, type AgentInboxSettingsValues } from "../shared/settings";

const MAX_OPTIONS = MAX_SIDEBAR_ITEM_CHOICES.map((count) => ({
  value: String(count),
  label: count === 0 ? "None" : `${count} items`,
}));

export function AgentInboxSettingsScreen({ theme }: PluginSurfaceProps) {
  const settings = useSettings(agentInboxSettings);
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
  const update = (patch: Partial<AgentInboxSettingsValues>) => {
    void settings.save({ ...values, ...patch }, revision);
  };

  // Keep a stored value outside the preset list selectable instead of silently remapping it.
  const maxValue = String(values.maxSidebarItems);
  const maxOptions = MAX_OPTIONS.some((option) => option.value === maxValue)
    ? MAX_OPTIONS
    : [...MAX_OPTIONS, { value: maxValue, label: `${values.maxSidebarItems} items` }];

  return (
    <View style={{ gap: 16 }}>
      <SettingsSection title="Sidebar">
        <SettingsCard>
          <SettingsSwitch
            label="Show items in sidebar"
            hint="Lists the most urgent unread items under the Inbox row."
            value={values.showSidebarItems}
            disabled={settings.saving}
            onValueChange={(value) => update({ showSidebarItems: value })}
          />
          <SettingsSelect
            label="Sidebar items"
            hint="How many unread items to list under the Inbox row."
            value={maxValue}
            options={maxOptions}
            disabled={settings.saving || !values.showSidebarItems}
            onValueChange={(value) => {
              const parsed = Number.parseInt(value, 10);
              if (Number.isInteger(parsed)) update({ maxSidebarItems: Math.min(10, Math.max(0, parsed)) });
            }}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Categories">
        <SettingsCard>
          <SettingsSwitch
            label="Approvals"
            hint="Permission requests waiting for Approve or Deny."
            value={values.includeApprovals}
            disabled={settings.saving}
            onValueChange={(value) => update({ includeApprovals: value })}
          />
          <SettingsSwitch
            label="Questions"
            hint="Structured questions, and replies that end by asking you something."
            value={values.includeQuestions}
            disabled={settings.saving}
            onValueChange={(value) => update({ includeQuestions: value })}
          />
          <SettingsSwitch
            label="Completed"
            hint="Turns that finished and are waiting for you to check the result."
            value={values.includeCompleted}
            disabled={settings.saving}
            onValueChange={(value) => update({ includeCompleted: value })}
          />
          <SettingsSwitch
            label="Errors"
            hint="Turns that failed, with the error message."
            value={values.includeErrors}
            disabled={settings.saving}
            onValueChange={(value) => update({ includeErrors: value })}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Agents">
        <SettingsCard>
          <SettingsSwitch
            label="Include background agents"
            hint="Also show items from helper agents that Paseo hides from tabs and lists."
            error={settings.saveError}
            value={values.includeBackgroundAgents}
            disabled={settings.saving}
            onValueChange={(value) => update({ includeBackgroundAgents: value })}
          />
          <SettingsSwitch
            label="Include subagents"
            hint="Show items from subagents managed by a parent agent."
            value={values.includeSubagents}
            disabled={settings.saving}
            onValueChange={(value) => update({ includeSubagents: value })}
          />
        </SettingsCard>
      </SettingsSection>

      <Text style={muted}>
        Settings are stored on this host and shared by its clients. Hidden categories are still recorded, so turning one
        back on shows its items. Permission requests are only answered when you press Approve or Deny.
      </Text>
    </View>
  );
}
