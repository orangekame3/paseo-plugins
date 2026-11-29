import { useSettings, type PluginSurfaceProps } from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
  TextInput,
} from "@getpaseo/plugin/client/ui";
import { useMemo, useState } from "react";
import { Text, View } from "react-native";
import { parsePatternList, serializePatternList, validatePatternList } from "../shared/patterns";
import { parseIntegerInput } from "../shared/presentation";
import {
  MAX_FILE_SIZE_KB,
  MAX_SETUP_COMMAND_CHARS,
  MAX_TIMEOUT_SECONDS,
  MIN_FILE_SIZE_KB,
  MIN_TIMEOUT_SECONDS,
  worktreeWarmupSettings,
  type WorktreeWarmupSettingsValues,
} from "../shared/settings";

/** Unsaved text, or null when the field shows the stored value. */
type Draft = string | null;
type Mode = WorktreeWarmupSettingsValues["setupCommandMode"];
type Theme = PluginSurfaceProps["theme"];
type TextValue = string;

const MODE_OPTIONS: readonly { label: string; value: Mode }[] = [
  { label: "Off", value: "off" },
  { label: "Auto-detect", value: "auto" },
  { label: "Custom", value: "custom" },
];

function PatternField(props: {
  theme: Theme;
  label: string;
  hint: string;
  value: TextValue;
  error: TextValue | null;
  disabled: boolean;
  onChangeText: (text: TextValue) => void;
}) {
  const { theme } = props;
  return (
    <SettingsRow label={props.label} hint={props.hint} error={props.error}>
      <TextInput
        multiline
        value={props.value}
        editable={!props.disabled}
        onChangeText={props.onChangeText}
        autoCapitalize="none"
        autoCorrect={false}
        spellCheck={false}
        accessibilityLabel={props.label}
        placeholder="One pattern per line"
        placeholderTextColor={theme.colors.foregroundMuted}
        style={{
          minHeight: 96,
          minWidth: 200,
          padding: 8,
          borderRadius: 6,
          borderWidth: 1,
          borderColor: props.error ? theme.colors.statusDanger : theme.colors.border,
          backgroundColor: theme.colors.surface0,
          color: theme.colors.foreground,
          fontSize: 13,
          textAlignVertical: "top",
        }}
      />
    </SettingsRow>
  );
}

function describeProblems(problems: { pattern: string; error: string }[]): TextValue | null {
  if (problems.length === 0) return null;
  return problems.map((problem) => (problem.pattern ? `${problem.pattern}: ${problem.error}` : problem.error)).join("\n");
}

export function WorktreeWarmupSettingsScreen({ theme, layout }: PluginSurfaceProps) {
  const settings = useSettings(worktreeWarmupSettings);

  // Drafts for text fields; they save only through the explicit Save action.
  const [copyDraft, setCopyDraft] = useState(null as Draft);
  const [excludeDraft, setExcludeDraft] = useState(null as Draft);
  const [sizeDraft, setSizeDraft] = useState(null as Draft);
  const [commandDraft, setCommandDraft] = useState(null as Draft);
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
        <SettingsSection title="Worktree Warmup">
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
        <SettingsSection title="Worktree Warmup">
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
  const update = (patch: Partial<WorktreeWarmupSettingsValues>) => {
    void settings.save({ ...values, ...patch }, revision);
  };

  const storedCopyText = serializePatternList(values.copyPatterns);
  const storedExcludeText = serializePatternList(values.excludePatterns);
  const copyText = copyDraft ?? storedCopyText;
  const excludeText = excludeDraft ?? storedExcludeText;
  const sizeText = sizeDraft ?? String(values.maxFileSizeKb);
  const commandText = commandDraft ?? values.customSetupCommand;
  const timeoutText = timeoutDraft ?? String(values.timeoutSeconds);

  const copyPatterns = parsePatternList(copyText);
  const excludePatterns = parsePatternList(excludeText);
  const copyError = describeProblems(validatePatternList(copyPatterns));
  const excludeError = describeProblems(validatePatternList(excludePatterns));
  const size = parseIntegerInput(sizeText, MIN_FILE_SIZE_KB, MAX_FILE_SIZE_KB);
  const timeout = parseIntegerInput(timeoutText, MIN_TIMEOUT_SECONDS, MAX_TIMEOUT_SECONDS);
  const command = commandText.trim();
  const commandError =
    command.length > MAX_SETUP_COMMAND_CHARS
      ? `Use at most ${MAX_SETUP_COMMAND_CHARS} characters.`
      : values.setupCommandMode === "custom" && command === ""
        ? "Custom mode needs a command, or nothing runs."
        : null;

  const valid = !copyError && !excludeError && size.ok && timeout.ok && command.length <= MAX_SETUP_COMMAND_CHARS;
  const dirty =
    serializePatternList(copyPatterns) !== storedCopyText ||
    serializePatternList(excludePatterns) !== storedExcludeText ||
    (size.ok && size.value !== values.maxFileSizeKb) ||
    (timeout.ok && timeout.value !== values.timeoutSeconds) ||
    command !== values.customSetupCommand;
  const canSave = dirty && valid && !saving;

  const clearDrafts = () => {
    setCopyDraft(null);
    setExcludeDraft(null);
    setSizeDraft(null);
    setCommandDraft(null);
    setTimeoutDraft(null);
  };

  const saveFields = async () => {
    if (!valid || !size.ok || !timeout.ok) return;
    const saved = await settings.save(
      {
        ...values,
        copyPatterns,
        excludePatterns,
        maxFileSizeKb: size.value,
        customSetupCommand: command,
        timeoutSeconds: timeout.value,
      },
      revision,
    );
    if (saved) clearDrafts();
  };

  const resetAll = async () => {
    if (await settings.reset()) clearDrafts();
  };

  return (
    <View style={styles.container}>
      <SettingsSection title="Automatic warmup">
        <SettingsCard>
          <SettingsSwitch
            label="Warm up new worktrees"
            hint="Runs when Paseo creates a git worktree. You can still warm up any linked worktree from its panel or with /warmup."
            value={values.enabled}
            disabled={saving}
            onValueChange={(value) => update({ enabled: value })}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Local files">
        <SettingsCard>
          <SettingsSwitch
            label="Copy local files from the source checkout"
            hint="Copies matching files that exist in the main checkout but not in the new worktree, such as .env files."
            value={values.copyFilesEnabled}
            disabled={saving}
            onValueChange={(value) => update({ copyFilesEnabled: value })}
          />
          <PatternField
            theme={theme}
            label="Copy patterns"
            hint="One relative path per line. Use * in the last part, such as .env.* or config/*.local.json. No .., absolute paths, or .git."
            value={copyText}
            error={copyError}
            disabled={saving}
            onChangeText={setCopyDraft}
          />
          <PatternField
            theme={theme}
            label="Exclude patterns"
            hint="Files matching these are never copied. A pattern without / matches the file name in any folder."
            value={excludeText}
            error={excludeError}
            disabled={saving}
            onChangeText={setExcludeDraft}
          />
          <SettingsSwitch
            label="Overwrite existing files"
            hint="Off keeps files that already exist in the worktree and lists them as skipped."
            value={values.overwriteExisting}
            disabled={saving}
            onValueChange={(value) => update({ overwriteExisting: value })}
          />
          <SettingsInput
            key={`size-${revision}`}
            label="Maximum file size (KB)"
            hint={`Larger files are skipped. ${MIN_FILE_SIZE_KB} to ${MAX_FILE_SIZE_KB}. At most 50 files are copied per run.`}
            error={size.ok ? null : size.error}
            placeholder="1024"
            initialValue={sizeText}
            disabled={saving}
            onChangeText={setSizeDraft}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Setup command">
        <SettingsCard>
          <SettingsSelect
            label="Setup command"
            hint="Off runs nothing. Auto-detect picks an install command from the lockfile in the worktree root. Custom runs your command."
            value={values.setupCommandMode}
            options={MODE_OPTIONS}
            disabled={saving}
            onValueChange={(value) => update({ setupCommandMode: value })}
          />
          <SettingsInput
            key={`command-${revision}`}
            label="Custom command"
            hint="Used when the mode is Custom. Runs in the worktree root through the shell."
            error={commandError}
            placeholder="pnpm install && pnpm build"
            initialValue={commandText}
            disabled={saving}
            onChangeText={setCommandDraft}
          />
          <SettingsInput
            key={`timeout-${revision}`}
            label="Timeout (seconds)"
            hint={`The command and its child processes are stopped after this long. ${MIN_TIMEOUT_SECONDS} to ${MAX_TIMEOUT_SECONDS}.`}
            error={timeout.ok ? null : timeout.error}
            placeholder="180"
            initialValue={timeoutText}
            disabled={saving}
            onChangeText={setTimeoutDraft}
          />
          <SettingsSwitch
            label="Wait for the setup command"
            hint="Off starts the command in the background so the worktree opens right away. On delays worktree creation until it ends."
            value={values.waitForSetupCommand}
            disabled={saving}
            onValueChange={(value) => update({ waitForSetupCommand: value })}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Save">
        <SettingsCard>
          <SettingsAction
            label="Save patterns and fields"
            hint={dirty ? (valid ? "You have unsaved changes." : "Fix the errors above to save.") : "No unsaved changes."}
            error={settings.saveError}
            actionLabel={saving ? "Saving..." : "Save"}
            disabled={!canSave}
            onPress={() => void saveFields()}
          />
          <SettingsAction
            label="Restore defaults"
            hint="Replaces every Worktree Warmup setting with its default."
            actionLabel="Reset"
            disabled={saving}
            onPress={() => void resetAll()}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Display">
        <SettingsCard>
          <SettingsSwitch
            label="Show workspace badges"
            hint="Shows Warming, Warmed, Partial, or Warmup failed under each workspace in the sidebar."
            value={values.showWorkspaceBadges}
            disabled={saving}
            onValueChange={(value) => update({ showWorkspaceBadges: value })}
          />
        </SettingsCard>
      </SettingsSection>

      <Text style={styles.muted}>
        Files are copied and setup commands run on this host with your user's permissions. Settings are stored on this
        host and shared by its clients.
      </Text>
    </View>
  );
}
