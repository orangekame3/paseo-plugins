import { useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { useMemo } from "react";
import { Text, View } from "react-native";
import {
  decodeProfileChoice,
  describeProfile,
  encodeProfileChoice,
  findProfile,
  NO_PROFILE_CHOICE,
} from "../shared/profile-helpers";
import { defaultProfileSettings, type DefaultProfileSettingsValues } from "../shared/settings";
import { useAgentProfiles } from "./profiles";

export function DefaultProfileSettingsScreen({ theme, host }: PluginSurfaceProps) {
  const settings = useSettings(defaultProfileSettings);
  const { profiles, isLoading, error, refetch, isRefetching } = useAgentProfiles(host.id);

  const styles = useMemo(
    () => ({
      container: { gap: 16 },
      text: { color: theme.colors.foreground, fontSize: 14 },
      muted: { color: theme.colors.foregroundMuted, fontSize: 13 },
      error: { color: theme.colors.foreground, fontSize: 13, fontWeight: "600" as const },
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
        <SettingsSection title="Default profile">
          <SettingsCard>
            <SettingsRow label="Could not load settings" error={settings.error} />
            <SettingsAction
              label="Try again"
              actionLabel="Reload"
              onPress={() => void settings.reload()}
            />
          </SettingsCard>
        </SettingsSection>
      </View>
    );
  }

  if (settings.status === "invalid") {
    return (
      <View style={styles.container}>
        <SettingsSection title="Default profile">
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
  const update = (patch: Partial<DefaultProfileSettingsValues>) => {
    void settings.save({ ...values, ...patch }, revision);
  };

  const selected = findProfile(profiles, values.defaultProfileId);
  const missing = values.defaultProfileId !== null && !selected && !isLoading && !error;
  const profileOptions = [
    { value: NO_PROFILE_CHOICE, label: "None (disabled)" },
    ...profiles.map((profile) => ({
      value: encodeProfileChoice(profile.id),
      label: `${profile.name} (${describeProfile(profile)})`,
    })),
  ];
  if (missing && values.defaultProfileId) {
    profileOptions.push({ value: encodeProfileChoice(values.defaultProfileId), label: "Missing profile" });
  }

  const profileHint = isLoading
    ? "Loading Agent Profiles from the host..."
    : profiles.length === 0
      ? "No Agent Profiles found. Create profiles in Settings -> Host -> Agent profiles, then refresh."
      : missing
        ? "The selected profile no longer exists on this host. Choose another profile."
        : "Applied to new composers on this host across all projects.";

  return (
    <View style={styles.container}>
      <SettingsSection title="Default profile">
        <SettingsCard>
          <SettingsSelect
            label="Default profile"
            hint={profileHint}
            error={error ? `Could not read Agent Profiles: ${error}` : settings.saveError}
            value={encodeProfileChoice(values.defaultProfileId)}
            options={profileOptions}
            disabled={settings.saving}
            onValueChange={(value) => update({ defaultProfileId: decodeProfileChoice(value) })}
          />
          <SettingsAction
            label="Refresh profiles"
            hint="Reload Agent Profiles after editing them in host settings."
            actionLabel={isRefetching ? "Refreshing..." : "Refresh"}
            disabled={isRefetching}
            onPress={() => void refetch()}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Behavior">
        <SettingsCard>
          <SettingsSwitch
            label="Auto-apply on New workspace"
            hint="Apply the default when the New workspace screen opens or its project changes."
            value={values.applyToNewWorkspace}
            disabled={settings.saving}
            onValueChange={(value) => update({ applyToNewWorkspace: value })}
          />
          <SettingsSwitch
            label="Auto-apply on new agent drafts"
            hint="Apply the default when a new agent composer opens in a workspace."
            value={values.applyToDraft}
            disabled={settings.saving}
            onValueChange={(value) => update({ applyToDraft: value })}
          />
          <SettingsSwitch
            label="Show profile switcher in composer"
            hint="Adds a Profile control to new agent and New workspace composers."
            value={values.showComposerSwitcher}
            disabled={settings.saving}
            onValueChange={(value) => update({ showComposerSwitcher: value })}
          />
        </SettingsCard>
      </SettingsSection>

      <Text style={styles.muted}>
        Running agents are never changed. Settings are stored on this host and shared by its clients.
      </Text>
    </View>
  );
}
