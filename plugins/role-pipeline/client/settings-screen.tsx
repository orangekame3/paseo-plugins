import { usePaseo, useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { Text, View } from "react-native";
import type { PipelineRole } from "../shared/contracts";
import {
  configuredProfileId,
  describeProfile,
  PIPELINE_ROLES,
  resolveRoleProfile,
  ROLE_LABELS,
  type AgentProfileLike,
} from "../shared/profiles";
import {
  MAX_FIX_ROUNDS,
  MAX_STAGE_TIMEOUT_MINUTES,
  MIN_FIX_ROUNDS,
  MIN_STAGE_TIMEOUT_MINUTES,
  rolePipelineSettings,
  type RolePipelineSettingsValues,
} from "../shared/settings";

const AUTO = "__auto__";
const NO_PROFILES: readonly AgentProfileLike[] = [];
const TIMEOUT_CHOICES = [1, 2, 5, 10, 15, 20, 30, 45, 60];

const ROLE_KEYS: Record<PipelineRole, "implementerProfileId" | "reviewerProfileId" | "gitOpsProfileId"> = {
  implementer: "implementerProfileId",
  reviewer: "reviewerProfileId",
  gitOps: "gitOpsProfileId",
};

const ROLE_HINTS: Record<PipelineRole, string> = {
  implementer: "Writes the code for /ship and fix rounds.",
  reviewer: "Reviews changes, runs checks, and gives the verdict.",
  gitOps: "Runs only when you hand off an approved run.",
};

export function RolePipelineSettingsScreen({ theme, host }: PluginSurfaceProps) {
  const settings = useSettings(rolePipelineSettings);
  const paseo = usePaseo();
  const profilesQuery = useQuery({
    queryKey: ["role-pipeline", "agent-profiles", host.id],
    queryFn: async () => {
      const { config } = await paseo.config.get();
      const profiles: readonly AgentProfileLike[] = (config.agentProfiles ?? NO_PROFILES) as readonly AgentProfileLike[];
      return profiles;
    },
    staleTime: 30_000,
  });
  const profiles = profilesQuery.data ?? NO_PROFILES;

  const styles = useMemo(
    () => ({
      container: { gap: 16 },
      muted: { color: theme.colors.foregroundMuted, fontSize: 13 },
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
        <SettingsSection title="Role Pipeline">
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
        <SettingsSection title="Role Pipeline">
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
  const update = (patch: Partial<RolePipelineSettingsValues>) => {
    void settings.save({ ...values, ...patch }, revision);
  };

  const fixRoundOptions = [];
  for (let rounds = MIN_FIX_ROUNDS; rounds <= MAX_FIX_ROUNDS; rounds++) {
    fixRoundOptions.push({ label: rounds === 0 ? "0 (stop after the first review)" : String(rounds), value: String(rounds) });
  }
  const timeoutValues = TIMEOUT_CHOICES.includes(values.stageTimeoutMinutes)
    ? TIMEOUT_CHOICES
    : [...TIMEOUT_CHOICES, values.stageTimeoutMinutes].sort((a, b) => a - b);
  const timeoutOptions = timeoutValues
    .filter((minutes) => minutes >= MIN_STAGE_TIMEOUT_MINUTES && minutes <= MAX_STAGE_TIMEOUT_MINUTES)
    .map((minutes) => ({ label: `${minutes} min`, value: String(minutes) }));

  return (
    <View style={styles.container}>
      <SettingsSection title="Roles">
        <SettingsCard>
          {profilesQuery.error ? (
            <SettingsRow
              label="Could not read Agent Profiles"
              error={profilesQuery.error instanceof Error ? profilesQuery.error.message : String(profilesQuery.error)}
            />
          ) : null}
          {PIPELINE_ROLES.map((role) => {
            const explicit = configuredProfileId(role, values);
            const options = [{ label: "Auto-detect", value: AUTO }];
            for (const profile of profiles) options.push({ label: profile.name, value: profile.id });
            if (explicit && !profiles.some((profile) => profile.id === explicit)) {
              options.push({ label: `Missing profile (${explicit})`, value: explicit });
            }
            const resolution = profilesQuery.isPending ? null : resolveRoleProfile(role, profiles, values);
            const hint = !resolution
              ? `${ROLE_HINTS[role]} Loading profiles...`
              : resolution.ok
                ? `${ROLE_HINTS[role]} Uses ${describeProfile(resolution.profile)}${resolution.source === "auto" ? " (auto-detected)" : ""}.`
                : ROLE_HINTS[role];
            return (
              <SettingsSelect
                key={role}
                label={ROLE_LABELS[role]}
                hint={hint}
                error={resolution && !resolution.ok ? resolution.error : null}
                value={explicit ?? AUTO}
                options={options}
                disabled={settings.saving}
                onValueChange={(value) => update({ [ROLE_KEYS[role]]: value === AUTO ? null : value })}
              />
            );
          })}
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Pipeline">
        <SettingsCard>
          <SettingsSelect
            label="Automatic fix rounds"
            hint="How many times /ship sends review findings back to the Implementer before stopping."
            value={String(values.maxFixRounds)}
            options={fixRoundOptions}
            disabled={settings.saving}
            onValueChange={(value) => update({ maxFixRounds: Number(value) })}
          />
          <SettingsSelect
            label="Stage timeout"
            hint="A worker turn that runs longer is stopped and the run fails."
            value={String(values.stageTimeoutMinutes)}
            options={timeoutOptions}
            disabled={settings.saving}
            onValueChange={(value) => update({ stageTimeoutMinutes: Number(value) })}
          />
          <SettingsSwitch
            label="Run workers in the background"
            hint="Hides worker agents from workspace tabs. Off keeps them visible so you can watch them."
            value={values.runWorkersInBackground}
            disabled={settings.saving}
            onValueChange={(value) => update({ runWorkersInBackground: value })}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Display">
        <SettingsCard>
          <SettingsSwitch
            label="Show workspace badges"
            hint="Shows the latest pipeline status under each workspace in the sidebar."
            value={values.showWorkspaceBadges}
            disabled={settings.saving}
            onValueChange={(value) => update({ showWorkspaceBadges: value })}
          />
          <SettingsSwitch
            label="Show Pipeline button in composer"
            hint="Adds a Pipeline pill to each agent's composer that opens the panel."
            value={values.showComposerPill}
            disabled={settings.saving}
            onValueChange={(value) => update({ showComposerPill: value })}
          />
          <SettingsSwitch
            label="Open the panel when a run starts"
            hint="Opens the Role Pipeline panel after /qa, /ship, or /gitops."
            value={values.autoOpenPanel}
            disabled={settings.saving}
            onValueChange={(value) => update({ autoOpenPanel: value })}
          />
        </SettingsCard>
      </SettingsSection>

      {settings.saveError ? <Text style={{ color: theme.colors.statusDanger, fontSize: 13 }}>{settings.saveError}</Text> : null}
      <Text style={styles.muted}>
        Profiles come from Settings, Agent Profiles on this host. Auto-detect matches profile ids, names, and notes by role keywords.
        Settings are stored on this host and shared by its clients.
      </Text>
    </View>
  );
}
