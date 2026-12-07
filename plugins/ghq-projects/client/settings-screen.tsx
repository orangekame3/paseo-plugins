import { useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { ghqSettings, type GhqSettingsValues } from "../shared/settings";

/** Unsaved text, or null when the field shows the stored value. */
type Draft = string | null;

const ISOLATION_OPTIONS = [
  { value: "worktree", label: "Worktree" },
  { value: "local", label: "Local" },
] as const;

const ACTION_OPTIONS = [
  { value: "register", label: "Register as a project" },
  { value: "create-workspace", label: "Create a workspace" },
] as const;

export function GhqSettingsScreen({ theme, layout }: PluginSurfaceProps) {
  const settings = useSettings(ghqSettings);
  const [pathDraft, setPathDraft] = useState(null as Draft);
  /** The settings revision the draft started from; saves use it so concurrent edits conflict. */
  const [draftRevision, setDraftRevision] = useState(null as Draft);
  /** Bumped to remount the input with the stored value after a save or discard. */
  const [inputEpoch, setInputEpoch] = useState(0);

  // A draft edited back to the stored value is clean again: forget its base revision.
  const storedPath = settings.status === "ready" ? settings.values.ghqPath : null;
  useEffect(() => {
    if (storedPath === null || pathDraft === null) return;
    if (pathDraft.trim() === storedPath.trim()) {
      setPathDraft(null);
      setDraftRevision(null);
    }
  }, [storedPath, pathDraft]);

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
        <SettingsSection title="GHQ Projects">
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
        <SettingsSection title="GHQ Projects">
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
  const update = (patch: Partial<GhqSettingsValues>) => {
    void settings.save({ ...values, ...patch }, revision);
  };

  const pathText = pathDraft ?? values.ghqPath;
  const trimmedPath = pathText.trim();
  const pathError =
    trimmedPath && !trimmedPath.startsWith("/") && !trimmedPath.startsWith("~") && !/^[a-zA-Z]:[\\/]/.test(trimmedPath)
      ? "Use an absolute path, such as /opt/homebrew/bin/ghq."
      : null;
  const pathDirty = trimmedPath !== values.ghqPath.trim();

  const staleDraft = draftRevision !== null && draftRevision !== revision;

  const clearDraft = () => {
    setPathDraft(null);
    setDraftRevision(null);
    setInputEpoch((epoch) => epoch + 1);
  };

  const editPath = (text: string) => {
    setPathDraft(text);
    setDraftRevision((current) => current ?? revision);
  };

  const savePath = async () => {
    if (pathError) return;
    // Save against the revision the edit started from, so a change from another client is
    // reported as a conflict instead of being overwritten.
    if (await settings.save({ ...values, ghqPath: trimmedPath }, draftRevision ?? revision)) clearDraft();
  };

  return (
    <View style={styles.container}>
      <SettingsSection title="ghq">
        <SettingsCard>
          <SettingsInput
            key={`ghq-path-${revision}-${inputEpoch}`}
            label="GHQ path"
            hint="Full path to the ghq executable on this host. Leave empty to find it on PATH and in common Nix, Homebrew, /usr/local, and Go locations."
            error={pathError}
            placeholder="Auto-detect"
            initialValue={pathText}
            disabled={saving}
            onChangeText={editPath}
          />
          <SettingsAction
            label="Save GHQ path"
            hint={
              !pathDirty
                ? "No unsaved changes."
                : pathError
                  ? "Fix the path to save."
                  : staleDraft
                    ? "Settings changed on another client since you started editing. Discard to load the latest value."
                    : "You have unsaved changes."
            }
            error={settings.saveError}
            actionLabel={saving ? "Saving..." : "Save"}
            disabled={!pathDirty || Boolean(pathError) || saving}
            onPress={() => void savePath()}
          />
          {pathDirty ? (
            <SettingsAction
              label="Discard changes"
              hint="Restores the stored GHQ path."
              actionLabel="Discard"
              disabled={saving}
              onPress={clearDraft}
            />
          ) : null}
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="New workspace screen">
        <SettingsCard>
          <SettingsSwitch
            label="Show the GHQ field"
            hint="Adds a GHQ search field to the New workspace screen."
            value={values.showNewWorkspaceItem}
            disabled={saving}
            onValueChange={(value) => update({ showNewWorkspaceItem: value })}
          />
          <SettingsSelect
            label="When a repository is picked"
            hint="Register adds it to the Project picker. Create a workspace starts one right away."
            value={values.newWorkspaceAction}
            options={ACTION_OPTIONS}
            disabled={saving || !values.showNewWorkspaceItem}
            onValueChange={(value) => update({ newWorkspaceAction: value })}
          />
          <SettingsSelect
            label="Default isolation"
            hint="What the GHQ field creates when it creates a workspace directly: a new Git worktree, or the repository folder itself."
            value={values.defaultIsolation}
            options={ISOLATION_OPTIONS}
            disabled={saving || !values.showNewWorkspaceItem}
            onValueChange={(value) => update({ defaultIsolation: value })}
          />
        </SettingsCard>
      </SettingsSection>

      <Text style={styles.muted}>
        Settings are stored on this host and shared by its clients. The GHQ Projects screen always offers both Worktree and
        Local.
      </Text>
    </View>
  );
}
