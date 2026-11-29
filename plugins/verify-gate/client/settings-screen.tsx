import { useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { useMemo, useState } from "react";
import { Text, View } from "react-native";
import { parseRetryLimitInput, parseTimeoutInput } from "../shared/presentation";
import {
  MAX_AUTO_FOLLOWUPS,
  MAX_TIMEOUT_SECONDS,
  MIN_AUTO_FOLLOWUPS,
  MIN_TIMEOUT_SECONDS,
  verifyGateSettings,
  type VerifyGateSettingsValues,
} from "../shared/settings";

/** Unsaved text, or null when the field shows the stored value. */
type Draft = string | null;

/** Which control started the latest save, so its error shows next to that control. */
type SaveTarget = "command" | "followup" | "toggle" | null;

export function VerifyGateSettingsScreen({ theme }: PluginSurfaceProps) {
  const settings = useSettings(verifyGateSettings);

  // Drafts for the two text fields; they save only through the explicit Save action.
  const [commandDraft, setCommandDraft] = useState(null as Draft);
  const [timeoutDraft, setTimeoutDraft] = useState(null as Draft);
  const [retryLimitDraft, setRetryLimitDraft] = useState(null as Draft);
  const [saveTarget, setSaveTarget] = useState(null as SaveTarget);

  const styles = useMemo(
    () => ({
      container: { gap: 16 },
      muted: { color: theme.colors.foregroundMuted, fontSize: 13 },
      error: { color: theme.colors.statusDanger, fontSize: 13 },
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
        <SettingsSection title="Verify Gate">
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
        <SettingsSection title="Verify Gate">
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
  const saveErrorFor = (target: Exclude<SaveTarget, null>) => (saveTarget === target ? settings.saveError : null);
  const update = (patch: Partial<VerifyGateSettingsValues>) => {
    setSaveTarget("toggle");
    void settings.save({ ...values, ...patch }, revision);
  };

  const commandText = commandDraft ?? values.defaultCommand;
  const timeoutText = timeoutDraft ?? String(values.timeoutSeconds);
  const timeout = parseTimeoutInput(timeoutText, MIN_TIMEOUT_SECONDS, MAX_TIMEOUT_SECONDS);
  const dirty = commandText.trim() !== values.defaultCommand || (timeout.ok && timeout.value !== values.timeoutSeconds);
  const canSave = dirty && timeout.ok && !settings.saving;

  const saveCommandFields = async () => {
    if (!timeout.ok) return;
    setSaveTarget("command");
    const saved = await settings.save(
      { ...values, defaultCommand: commandText.trim(), timeoutSeconds: timeout.value },
      revision,
    );
    if (saved) {
      setCommandDraft(null);
      setTimeoutDraft(null);
    }
  };

  const retryLimitText = retryLimitDraft ?? String(values.maxAutoFollowups);
  const retryLimit = parseRetryLimitInput(retryLimitText, MIN_AUTO_FOLLOWUPS, MAX_AUTO_FOLLOWUPS);
  const retryLimitDirty = retryLimit.ok && retryLimit.value !== values.maxAutoFollowups;
  const canSaveRetryLimit = retryLimitDirty && !settings.saving;

  const saveRetryLimit = async () => {
    if (!retryLimit.ok) return;
    setSaveTarget("followup");
    const saved = await settings.save({ ...values, maxAutoFollowups: retryLimit.value }, revision);
    if (saved) setRetryLimitDraft(null);
  };

  const toggleError = saveErrorFor("toggle");

  return (
    <View style={styles.container}>
      {toggleError ? (
        <Text style={styles.error} accessibilityRole="alert">
          Could not save the setting: {toggleError}
        </Text>
      ) : null}
      <SettingsSection title="Command">
        <SettingsCard>
          <SettingsInput
            label="Default command"
            hint="Runs in the agent's working directory. Leave empty to detect from package.json, pyproject.toml, Cargo.toml, go.mod, Taskfile, or Makefile."
            placeholder="npm test"
            initialValue={values.defaultCommand}
            disabled={settings.saving}
            onChangeText={setCommandDraft}
          />
          <SettingsInput
            label="Timeout (seconds)"
            hint={`The command is stopped after this long. ${MIN_TIMEOUT_SECONDS} to ${MAX_TIMEOUT_SECONDS}.`}
            error={timeout.ok ? null : timeout.error}
            placeholder="120"
            initialValue={String(values.timeoutSeconds)}
            disabled={settings.saving}
            onChangeText={setTimeoutDraft}
          />
          <SettingsAction
            label="Save command settings"
            hint={dirty ? "You have unsaved changes." : "No unsaved changes."}
            error={saveErrorFor("command")}
            actionLabel={settings.saving ? "Saving..." : "Save"}
            disabled={!canSave}
            onPress={() => void saveCommandFields()}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Automatic runs">
        <SettingsCard>
          <SettingsSwitch
            label="Run when an agent finishes a turn"
            hint="Runs the command after each completed turn of an agent in a workspace."
            value={values.autoRunOnTurnEnd}
            disabled={settings.saving}
            onValueChange={(value) => update({ autoRunOnTurnEnd: value })}
          />
          <SettingsSwitch
            label="Only when there are uncommitted changes"
            hint="Skips automatic runs on clean trees and outside git repositories. /verify always runs."
            value={values.requireGitChanges}
            disabled={settings.saving}
            onValueChange={(value) => update({ requireGitChanges: value })}
          />
          <SettingsSwitch
            label="Skip background agents"
            hint="Do not run after turns of hidden helper agents."
            value={values.skipBackgroundAgents}
            disabled={settings.saving}
            onValueChange={(value) => update({ skipBackgroundAgents: value })}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Auto-followup">
        <SettingsCard>
          <SettingsSwitch
            label="Ask the agent to fix failed automatic runs"
            hint="When an automatic run fails or times out, sends the failure back to the agent as a new prompt. Manual runs never do this."
            value={values.autoFollowupOnFailure}
            disabled={settings.saving}
            onValueChange={(value) => update({ autoFollowupOnFailure: value })}
          />
          <SettingsInput
            label="Follow-ups per turn"
            hint={`Stops after this many follow-ups in a row. A turn you start resets the count. ${MIN_AUTO_FOLLOWUPS} to ${MAX_AUTO_FOLLOWUPS}.`}
            error={retryLimit.ok ? null : retryLimit.error}
            placeholder="2"
            initialValue={String(values.maxAutoFollowups)}
            disabled={settings.saving}
            onChangeText={setRetryLimitDraft}
          />
          <SettingsAction
            label="Save follow-up limit"
            hint={retryLimitDirty ? "You have unsaved changes." : "No unsaved changes."}
            error={saveErrorFor("followup")}
            actionLabel={settings.saving ? "Saving..." : "Save"}
            disabled={!canSaveRetryLimit}
            onPress={() => void saveRetryLimit()}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Display">
        <SettingsCard>
          <SettingsSwitch
            label="Show workspace badges"
            hint="Shows Verified, Failed, or Verifying under each workspace in the sidebar."
            value={values.showWorkspaceBadges}
            disabled={settings.saving}
            onValueChange={(value) => update({ showWorkspaceBadges: value })}
          />
          <SettingsSwitch
            label="Show Verify button in composer"
            hint="Adds a Verify pill to each agent's composer."
            value={values.showComposerPill}
            disabled={settings.saving}
            onValueChange={(value) => update({ showComposerPill: value })}
          />
        </SettingsCard>
      </SettingsSection>

      <Text style={styles.muted}>
        Commands run on this host with your user's permissions. Settings are stored on this host and shared by its
        clients.
      </Text>
    </View>
  );
}
