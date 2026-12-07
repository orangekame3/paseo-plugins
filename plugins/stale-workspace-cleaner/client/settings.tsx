import { type PluginSurfaceProps, useRpc, useSettings } from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsInput,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { type CleanupReport, cleanupRun, cleanupStatus } from "../shared/rpc";
import {
  CHECK_INTERVAL_MINUTES_RANGE,
  type CleanupSettingsValues,
  INACTIVE_DAYS_RANGE,
  MERGED_PR_GRACE_HOURS_RANGE,
  cleanupSettings,
  formatPathList,
  parsePathList,
} from "../shared/settings";

const STATUS_QUERY_KEY = ["stale-workspace-cleaner", "status"] as const;
const MAX_LISTED = 20;

interface Draft {
  enabled: boolean;
  inactiveDays: string;
  checkIntervalMinutes: string;
  autoArchiveStale: boolean;
  autoArchiveMergedPrs: boolean;
  mergedPrGraceHours: string;
  skipDirtyWorktrees: boolean;
  includeLocalCheckouts: boolean;
  ignoredUntrackedFiles: string;
}

function toDraft(values: CleanupSettingsValues): Draft {
  return {
    enabled: values.enabled,
    inactiveDays: String(values.inactiveDays),
    checkIntervalMinutes: String(values.checkIntervalMinutes),
    autoArchiveStale: values.autoArchiveStale,
    autoArchiveMergedPrs: values.autoArchiveMergedPrs,
    mergedPrGraceHours: String(values.mergedPrGraceHours),
    skipDirtyWorktrees: values.skipDirtyWorktrees,
    includeLocalCheckouts: values.includeLocalCheckouts,
    ignoredUntrackedFiles: formatPathList(values.ignoredUntrackedFiles),
  };
}

function normalizeNumber(text: string): string {
  const trimmed = text.trim();
  return /^\d+$/.test(trimmed) ? String(Number.parseInt(trimmed, 10)) : trimmed;
}

function sameDraft(a: Draft, b: Draft): boolean {
  return (
    a.enabled === b.enabled &&
    normalizeNumber(a.inactiveDays) === normalizeNumber(b.inactiveDays) &&
    normalizeNumber(a.checkIntervalMinutes) === normalizeNumber(b.checkIntervalMinutes) &&
    a.autoArchiveStale === b.autoArchiveStale &&
    a.autoArchiveMergedPrs === b.autoArchiveMergedPrs &&
    normalizeNumber(a.mergedPrGraceHours) === normalizeNumber(b.mergedPrGraceHours) &&
    a.skipDirtyWorktrees === b.skipDirtyWorktrees &&
    a.includeLocalCheckouts === b.includeLocalCheckouts &&
    formatPathList(parsePathList(a.ignoredUntrackedFiles)) ===
      formatPathList(parsePathList(b.ignoredUntrackedFiles))
  );
}

function parseInteger(text: string, range: { min: number; max: number }): number | null {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number.parseInt(trimmed, 10);
  return value >= range.min && value <= range.max ? value : null;
}

function rangeError(text: string, range: { min: number; max: number }): string | null {
  return parseInteger(text, range) === null
    ? `Enter a whole number from ${range.min} to ${range.max}.`
    : null;
}

function formatTime(iso: string | null): string {
  if (!iso) return "Not scheduled";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function CleanupSettingsScreen({ theme, layout }: PluginSurfaceProps) {
  const settings = useSettings(cleanupSettings);
  const queryClient = useQueryClient();
  const fetchStatus = useRpc(cleanupStatus);
  const runCleanup = useRpc(cleanupRun);

  const status = useQuery({ queryKey: STATUS_QUERY_KEY, queryFn: () => fetchStatus({}) });
  const run = useMutation({
    mutationFn: (dryRun: boolean) => runCleanup({ dryRun }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: STATUS_QUERY_KEY }),
  });
  const [confirmingRun, setConfirmingRun] = useState(false);

  // Draft state: SettingsInput owns in-progress text; values persist only on Save.
  const [synced, setSynced] = useState<{ revision: string; draft: Draft } | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [inputGeneration, setInputGeneration] = useState(0);

  const readyRevision = settings.status === "ready" ? settings.revision : null;
  const readyValues = settings.status === "ready" ? settings.values : null;
  useEffect(() => {
    if (!readyRevision || !readyValues) return;
    if (synced?.revision === readyRevision) return;
    const dirty = synced !== null && draft !== null && !sameDraft(draft, synced.draft);
    const next = toDraft(readyValues);
    // Keep unsaved edits when another client saves; Save then reports the conflict.
    if (dirty && !sameDraft(draft, next)) return;
    setSynced({ revision: readyRevision, draft: next });
    setDraft(next);
    setInputGeneration((value) => value + 1);
  }, [readyRevision, readyValues, synced, draft]);

  const styles = useMemo(
    () => ({
      body: { gap: layout.compact ? 6 : 8, paddingVertical: layout.compact ? 4 : 6 },
      text: { color: theme.colors.foreground, fontSize: layout.compact ? 13 : 14 },
      muted: { color: theme.colors.foregroundMuted, fontSize: layout.compact ? 12 : 13 },
      success: { color: theme.colors.statusSuccess, fontSize: layout.compact ? 13 : 14 },
      warning: { color: theme.colors.statusWarning, fontSize: layout.compact ? 13 : 14 },
      danger: { color: theme.colors.statusDanger, fontSize: layout.compact ? 13 : 14 },
      item: { paddingLeft: layout.compact ? 8 : 12, gap: 2 },
      container: { gap: layout.compact ? 16 : 24 },
    }),
    [theme, layout.compact],
  );

  if (settings.status === "loading") {
    return <Text style={styles.muted}>Loading settings...</Text>;
  }
  if (settings.status === "error" || settings.status === "invalid") {
    return (
      <SettingsSection title="Settings">
        <SettingsCard>
          <SettingsRow label="Settings unavailable" error={settings.error} />
          {settings.status === "invalid" ? (
            <SettingsAction
              label="Reset to defaults"
              hint="Replaces the stored settings with the default values."
              actionLabel="Reset"
              disabled={settings.saving}
              onPress={() => void settings.reset()}
            />
          ) : (
            <SettingsAction label="Try again" actionLabel="Reload" onPress={() => void settings.reload()} />
          )}
        </SettingsCard>
      </SettingsSection>
    );
  }
  if (!draft || !synced) {
    return <Text style={styles.muted}>Loading settings...</Text>;
  }

  const inactiveDaysError = rangeError(draft.inactiveDays, INACTIVE_DAYS_RANGE);
  const intervalError = rangeError(draft.checkIntervalMinutes, CHECK_INTERVAL_MINUTES_RANGE);
  const graceError = rangeError(draft.mergedPrGraceHours, MERGED_PR_GRACE_HOURS_RANGE);
  const dirty = !sameDraft(draft, synced.draft);
  const stale = synced.revision !== settings.revision;
  const canSave = dirty && !inactiveDaysError && !intervalError && !graceError && !settings.saving;
  const update = (patch: Partial<Draft>) => setDraft((current) => (current ? { ...current, ...patch } : current));

  async function save() {
    if (!draft || !synced) return;
    const inactiveDays = parseInteger(draft.inactiveDays, INACTIVE_DAYS_RANGE);
    const checkIntervalMinutes = parseInteger(draft.checkIntervalMinutes, CHECK_INTERVAL_MINUTES_RANGE);
    const mergedPrGraceHours = parseInteger(draft.mergedPrGraceHours, MERGED_PR_GRACE_HOURS_RANGE);
    if (inactiveDays === null || checkIntervalMinutes === null || mergedPrGraceHours === null) return;
    await settings.save(
      {
        enabled: draft.enabled,
        inactiveDays,
        checkIntervalMinutes,
        autoArchiveStale: draft.autoArchiveStale,
        autoArchiveMergedPrs: draft.autoArchiveMergedPrs,
        mergedPrGraceHours,
        skipDirtyWorktrees: draft.skipDirtyWorktrees,
        includeLocalCheckouts: draft.includeLocalCheckouts,
        ignoredUntrackedFiles: parsePathList(draft.ignoredUntrackedFiles),
      },
      synced.revision,
    );
  }

  function discard() {
    if (!readyValues || !readyRevision) return;
    const next = toDraft(readyValues);
    setSynced({ revision: readyRevision, draft: next });
    setDraft(next);
    setInputGeneration((value) => value + 1);
  }

  const report: CleanupReport | null = run.data ?? status.data?.lastReport ?? null;
  const running = run.isPending;
  const saveHint = stale
    ? "Settings changed on another client. Discard to load them, or Save to overwrite."
    : dirty
      ? "You have unsaved changes."
      : "All changes saved.";

  return (
    <View style={styles.container}>
      <SettingsSection title="Schedule">
        <SettingsCard>
          <SettingsSwitch
            label="Automatic cleanup"
            hint="Run cleanup on a schedule. The first check runs 30 seconds after the plugin starts. Manual runs work when this is off."
            value={draft.enabled}
            onValueChange={(enabled) => update({ enabled })}
          />
          <SettingsInput
            key={`interval-${inputGeneration}`}
            label="Check interval (minutes)"
            hint="How often the daemon looks for stale workspaces."
            initialValue={draft.checkIntervalMinutes}
            placeholder="60"
            error={intervalError}
            onChangeText={(checkIntervalMinutes) => update({ checkIntervalMinutes })}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Merged pull requests">
        <SettingsCard>
          <SettingsSwitch
            label="Archive merged PR worktrees"
            hint="Archive a worktree once the GitHub pull request for its branch is merged, without waiting for Inactive days. Uses the gh CLI; without gh or a GitHub login, no PR is detected."
            value={draft.autoArchiveMergedPrs}
            onValueChange={(autoArchiveMergedPrs) => update({ autoArchiveMergedPrs })}
          />
          <SettingsInput
            key={`grace-${inputGeneration}`}
            label="Grace period after merge (hours)"
            hint="Wait this long after the merge before archiving, from 0 to 168. 0 archives at the next check."
            initialValue={draft.mergedPrGraceHours}
            placeholder="0"
            error={graceError}
            onChangeText={(mergedPrGraceHours) => update({ mergedPrGraceHours })}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Inactive workspaces">
        <SettingsCard>
          <SettingsSwitch
            label="Archive inactive workspaces automatically"
            hint="Let scheduled checks archive unmerged workspaces after Inactive days. When off, only Preview and Run cleanup now include them."
            value={draft.autoArchiveStale}
            onValueChange={(autoArchiveStale) => update({ autoArchiveStale })}
          />
          <SettingsInput
            key={`inactive-${inputGeneration}`}
            label="Inactive days"
            hint="A workspace is inactive after this many days without workspace or agent activity, from 1 to 365."
            initialValue={draft.inactiveDays}
            placeholder="8"
            error={inactiveDaysError}
            onChangeText={(inactiveDays) => update({ inactiveDays })}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Protection">
        <SettingsCard>
          <SettingsSwitch
            label="Skip dirty worktrees"
            hint="Keep workspaces with changes to tracked files, untracked files, or commits that are not pushed. For a merged PR, commits already in the PR count as pushed. Changes to tracked files always keep a merged PR worktree, even when this is off."
            value={draft.skipDirtyWorktrees}
            onValueChange={(skipDirtyWorktrees) => update({ skipDirtyWorktrees })}
          />
          <SettingsInput
            key={`ignored-${inputGeneration}`}
            label="Ignored untracked files"
            hint="Comma separated paths, relative to the worktree root, that do not count as local work. End a path with / to ignore a folder."
            initialValue={draft.ignoredUntrackedFiles}
            placeholder="paseo.json"
            onChangeText={(ignoredUntrackedFiles) => update({ ignoredUntrackedFiles })}
          />
          <SettingsSwitch
            label="Include local checkouts"
            hint="Also archive inactive local checkout workspaces. Archiving hides the workspace and never deletes the folder. Pinned workspaces and workspaces with running agents are always kept."
            value={draft.includeLocalCheckouts}
            onValueChange={(includeLocalCheckouts) => update({ includeLocalCheckouts })}
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Save">
        <SettingsCard>
          <SettingsAction
            label={settings.saving ? "Saving..." : "Save settings"}
            hint={saveHint}
            error={settings.saveError}
            actionLabel="Save"
            disabled={!canSave}
            onPress={() => void save()}
          />
          {dirty || stale ? (
            <SettingsAction
              label="Discard changes"
              actionLabel="Discard"
              disabled={settings.saving}
              onPress={discard}
            />
          ) : null}
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Run">
        <SettingsCard>
          <SettingsRow
            label="Schedule"
            hint={`Last run: ${formatTime(status.data?.lastRunAt ?? null)}. Next check: ${formatTime(
              status.data?.nextCheckAt ?? null,
            )}.`}
            error={status.error ? errorMessage(status.error) : null}
          />
          <SettingsAction
            label="Preview (Dry run)"
            hint="List the workspaces that would be archived, using the saved settings. Nothing is archived."
            actionLabel="Preview"
            disabled={running}
            onPress={() => {
              setConfirmingRun(false);
              run.mutate(true);
            }}
          />
          {confirmingRun ? (
            <SettingsAction
              label="Archive stale workspaces now?"
              hint="Archives every eligible workspace using the saved settings, including inactive ones when automatic archiving of them is off. Run a preview first to check the list."
              actionLabel="Archive"
              disabled={running}
              onPress={() => {
                setConfirmingRun(false);
                run.mutate(false);
              }}
            />
          ) : (
            <SettingsAction
              label="Run cleanup now"
              hint="Archive eligible workspaces immediately."
              actionLabel="Run now"
              disabled={running}
              onPress={() => setConfirmingRun(true)}
            />
          )}
          {confirmingRun ? (
            <SettingsAction label="Keep workspaces" actionLabel="Cancel" onPress={() => setConfirmingRun(false)} />
          ) : null}
          {running ? <SettingsRow label="Running cleanup..." /> : null}
          {run.error ? <SettingsRow label="Cleanup failed" error={errorMessage(run.error)} /> : null}
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title="Latest report">
        <SettingsCard>
          <SettingsRow label={report ? (report.dryRun ? "Preview" : "Cleanup") : "No runs yet"}>
            {report ? <ReportSummary report={report} styles={styles} /> : null}
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>
    </View>
  );
}

interface ReportStyles {
  body: object;
  text: object;
  muted: object;
  success: object;
  warning: object;
  danger: object;
  item: object;
}

function ReportSummary({ report, styles }: { report: CleanupReport; styles: ReportStyles }) {
  const archivedLabel = report.dryRun ? "Would archive" : "Archived";
  return (
    <View style={styles.body}>
      <Text style={styles.muted}>
        {formatTime(report.ranAt)}. Scanned {report.scannedCount} workspaces.
      </Text>
      <Text style={styles.success}>
        {archivedLabel}: {report.archived.length}
      </Text>
      <ItemList
        items={report.archived.map((item) => ({
          key: item.workspaceId,
          title: `${item.name}: ${item.reason}`,
          detail: item.cwd,
        }))}
        styles={styles}
      />
      <Text style={styles.warning}>Skipped: {report.skipped.length}</Text>
      <ItemList
        items={report.skipped.map((item) => ({
          key: item.workspaceId,
          title: item.name,
          detail: item.reason,
        }))}
        styles={styles}
      />
      <Text style={styles.danger}>Errors: {report.errors.length}</Text>
      <ItemList
        items={report.errors.map((item) => ({
          key: item.workspaceId,
          title: item.name,
          detail: item.message,
        }))}
        styles={styles}
      />
      {report.prunedRepos.length > 0 ? (
        <Text style={styles.muted}>Pruned worktree records in {report.prunedRepos.join(", ")}</Text>
      ) : null}
    </View>
  );
}

function ItemList({
  items,
  styles,
}: {
  items: Array<{ key: string; title: string; detail: string }>;
  styles: ReportStyles;
}) {
  if (items.length === 0) return null;
  const shown = items.slice(0, MAX_LISTED);
  return (
    <View style={styles.item}>
      {shown.map((item) => (
        <View key={item.key}>
          <Text style={styles.text}>{item.title}</Text>
          {item.detail ? <Text style={styles.muted}>{item.detail}</Text> : null}
        </View>
      ))}
      {items.length > shown.length ? (
        <Text style={styles.muted}>and {items.length - shown.length} more</Text>
      ) : null}
    </View>
  );
}
