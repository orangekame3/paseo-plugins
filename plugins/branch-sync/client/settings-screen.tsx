import { useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
  TextInput,
} from "@getpaseo/plugin/client/ui";
import { useMemo, useState } from "react";
import { Text, View } from "react-native";
import { parseBranchPatterns } from "../shared/branch-filter";
import { parseIntegerInput } from "../shared/presentation";
import {
  branchSyncSettings,
  MAX_BRANCH_PATTERNS_CHARS,
  MAX_FETCH_TIMEOUT_SECONDS,
  MIN_FETCH_TIMEOUT_SECONDS,
  type BranchSyncSettingsValues,
} from "../shared/settings";

/** Unsaved text, or null when the field shows the stored value. */
type Draft = string | null;

export function BranchSyncSettingsScreen({ theme, layout }: PluginSurfaceProps) {
  const settings = useSettings(branchSyncSettings);
  const [patternsDraft, setPatternsDraft] = useState(null as Draft);
  const [timeoutDraft, setTimeoutDraft] = useState(null as Draft);

  const styles = useMemo(
    () => ({
      container: { gap: layout.compact ? 12 : 16 },
      muted: { color: theme.colors.foregroundMuted, fontSize: 13 },
    }),
    [theme, layout.compact],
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
        <SettingsSection title="Branch Sync">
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
        <SettingsSection title="Branch Sync">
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
  const saving = settings.saving;
  const update = (patch: Partial<BranchSyncSettingsValues>) => {
    void settings.save({ ...values, ...patch }, revision);
  };

  const patternsText = patternsDraft ?? values.branchPatterns;
  const normalizedPatterns = parseBranchPatterns(patternsText).join("\n");
  const patternsError =
    patternsText.length > MAX_BRANCH_PATTERNS_CHARS ? `Use at most ${MAX_BRANCH_PATTERNS_CHARS} characters.` : null;
  const timeoutText = timeoutDraft ?? String(values.fetchTimeoutSeconds);
  const timeout = parseIntegerInput(timeoutText, MIN_FETCH_TIMEOUT_SECONDS, MAX_FETCH_TIMEOUT_SECONDS);

  const valid = !patternsError && timeout.ok;
  const dirty =
    normalizedPatterns !== parseBranchPatterns(values.branchPatterns).join("\n") ||
    (timeout.ok && timeout.value !== values.fetchTimeoutSeconds);
  const canSave = dirty && valid && !saving;

  const clearDrafts = () => {
    setPatternsDraft(null);
    setTimeoutDraft(null);
  };

  const saveFields = async () => {
    if (!valid || !timeout.ok) return;
    const saved = await settings.save(
      { ...values, branchPatterns: normalizedPatterns, fetchTimeoutSeconds: timeout.value },
      revision,
    );
    if (saved) clearDrafts();
  };

  const resetAll = async () => {
    if (await settings.reset()) clearDrafts();
  };

  return (
    <View style={styles.container}>
      <SettingsSection title="New workspaces">
        <SettingsCard>
          <SettingsSwitch
            label="Sync when a workspace is created"
            hint="Fetches the base branch before Paseo creates a worktree, so the new branch starts from the latest remote commit."
            value={values.enabled}
            disabled={saving}
            onValueChange={(value) => update({ enabled: value })}
          />
          <SettingsSwitch
            label="Fast-forward the local base branch"
            hint="When the local base branch is behind, moves it forward too. A checked-out base branch with local changes is left alone."
            value={values.updateLocalBaseBranch}
            disabled={saving}
            onValueChange={(value) => update({ updateLocalBaseBranch: value })}
          />
          <SettingsRow
            label="Branch patterns"
            hint="One pattern per line or comma separated, such as develop, main, or release/*. * stays within one path part, ** crosses them. Empty syncs every branch."
            error={patternsError}
          >
            <TextInput
              multiline
              value={patternsText}
              editable={!saving}
              onChangeText={setPatternsDraft}
              autoCapitalize="none"
              autoCorrect={false}
              spellCheck={false}
              accessibilityLabel="Branch patterns"
              placeholder="develop"
              placeholderTextColor={theme.colors.foregroundMuted}
              style={{
                minHeight: 72,
                minWidth: layout.compact ? 160 : 200,
                padding: 8,
                borderRadius: 6,
                borderWidth: 1,
                borderColor: patternsError ? theme.colors.statusDanger : theme.colors.border,
                backgroundColor: theme.colors.surface0,
                color: theme.colors.foreground,
                fontSize: 13,
                textAlignVertical: "top",
              }}
            />
          </SettingsRow>
          <SettingsInput
            key={`timeout-${revision}`}
            label="Fetch timeout (seconds)"
            hint={`Paseo waits at most 30 seconds for the plugin. ${MIN_FETCH_TIMEOUT_SECONDS} to ${MAX_FETCH_TIMEOUT_SECONDS}.`}
            error={timeout.ok ? null : timeout.error}
            placeholder="15"
            initialValue={timeoutText}
            disabled={saving}
            onChangeText={setTimeoutDraft}
          />
          <SettingsAction
            label="Save patterns and timeout"
            hint={dirty ? (valid ? "You have unsaved changes." : "Fix the errors above to save.") : "No unsaved changes."}
            error={settings.saveError}
            actionLabel={saving ? "Saving..." : "Save"}
            disabled={!canSave}
            onPress={() => void saveFields()}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Local checkouts">
        <SettingsCard>
          <SettingsSwitch
            label="Sync local workspaces"
            hint="Also fetches when you open a folder as a workspace or check out an existing branch into a worktree."
            value={values.syncLocalWorkspace}
            disabled={saving}
            onValueChange={(value) => update({ syncLocalWorkspace: value })}
          />
          <SettingsSwitch
            label="Fast-forward local checkouts"
            hint="Pulls with --ff-only when the checkout is behind and has no uncommitted changes to tracked files."
            value={values.pullLocalWorkspace}
            disabled={saving}
            onValueChange={(value) => update({ pullLocalWorkspace: value })}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Failures">
        <SettingsCard>
          <SettingsSwitch
            label="Strict mode"
            hint="Stops workspace creation when the fetch fails or the branch has diverged from the remote. Off records the problem and continues."
            value={values.strictMode}
            disabled={saving}
            onValueChange={(value) => update({ strictMode: value })}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Display">
        <SettingsCard>
          <SettingsSwitch
            label="Show workspace badges"
            hint="Shows Synced, behind, ahead, Diverged, or Fetch failed under each workspace in the sidebar."
            value={values.showBadges}
            disabled={saving}
            onValueChange={(value) => update({ showBadges: value })}
          />
          <SettingsAction
            label="Restore defaults"
            hint="Replaces every Branch Sync setting with its default."
            actionLabel="Reset"
            disabled={saving}
            onPress={() => void resetAll()}
          />
        </SettingsCard>
      </SettingsSection>

      <Text style={styles.muted}>
        Git runs on this host with your user's credentials. Settings are stored on this host and shared by its clients.
      </Text>
    </View>
  );
}
