import { useRpc, type PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { Loading, ScrollView } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import {
  cancelWarmupRpc,
  getWarmupStatusesRpc,
  runWarmupRpc,
  type SetupRun,
  type WarmupRecord,
  type WarmupStatus,
  type WarmupSummary,
} from "../shared/contracts";
import { formatBytes, formatDuration, setupStatusLabel, statusLabel } from "../shared/presentation";
import { detailQueryKey, requestStatusRefresh, useStatusRefreshSignal } from "./signals";

type Theme = PluginWorkspacePanelProps["theme"];
type Note = { tone: "error" | "info"; text: string } | null;
type Busy = "warmup" | "setup" | "cancel" | null;
type Flag = boolean;

// Live updates drive refreshes; this slow poll only covers missed events after a reconnect.
const FALLBACK_POLL_MS = 30_000;

function statusColor(theme: Theme, status: WarmupStatus | null): string {
  switch (status) {
    case "ready":
      return theme.colors.statusSuccess;
    case "partial":
      return theme.colors.statusWarning;
    case "failed":
      return theme.colors.statusDanger;
    case "running":
      return theme.colors.accent;
    default:
      return theme.colors.foregroundMuted;
  }
}

function formatTime(iso: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
}

function ActionButton(props: {
  theme: Theme;
  label: string;
  onPress: () => void;
  disabled?: Flag;
  primary?: Flag;
  compact: Flag;
}) {
  const { theme, primary, disabled, compact } = props;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      disabled={disabled}
      onPress={props.onPress}
      style={({ pressed }) => ({
        paddingHorizontal: compact ? 10 : 14,
        paddingVertical: compact ? 6 : 8,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: primary ? theme.colors.accent : theme.colors.border,
        backgroundColor: primary ? theme.colors.accent : theme.colors.surface1,
        opacity: disabled ? 0.5 : pressed ? 0.8 : 1,
      })}
    >
      <Text style={{ color: primary ? theme.colors.accentForeground : theme.colors.foreground, fontSize: 13 }}>
        {props.label}
      </Text>
    </Pressable>
  );
}

function Section(props: { theme: Theme; title: string; children: ReactNode; compact: Flag }) {
  const { theme } = props;
  return (
    <View
      style={{
        gap: 6,
        padding: props.compact ? 10 : 12,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
      }}
    >
      <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "600" }}>{props.title}</Text>
      {props.children}
    </View>
  );
}

function Line(props: { theme: Theme; label: string; value: string; mono?: Flag; monoFont: string }) {
  const { theme } = props;
  return (
    <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, minWidth: 96 }}>{props.label}</Text>
      <Text
        selectable
        style={{
          color: theme.colors.foreground,
          fontSize: 12,
          flexShrink: 1,
          fontFamily: props.mono ? props.monoFont : undefined,
        }}
      >
        {props.value}
      </Text>
    </View>
  );
}

function SetupSection(props: { theme: Theme; setup: SetupRun; compact: Flag; monoFont: string }) {
  const { theme, setup, monoFont } = props;
  const [expanded, setExpanded] = useState(setup.status !== "passed");
  const color =
    setup.status === "passed"
      ? theme.colors.statusSuccess
      : setup.status === "running"
        ? theme.colors.accent
        : setup.status === "cancelled"
          ? theme.colors.foregroundMuted
          : theme.colors.statusDanger;
  return (
    <Section theme={theme} title="Setup command" compact={props.compact}>
      <Text selectable style={{ color: theme.colors.foreground, fontSize: 12, fontFamily: monoFont }}>
        {setup.command}
      </Text>
      <Text style={{ color, fontSize: 12 }}>
        {setupStatusLabel(setup.status)}
        {setup.exitCode !== null ? ` · exit ${setup.exitCode}` : ""}
        {setup.durationMs !== null ? ` · ${formatDuration(setup.durationMs)}` : ""}
      </Text>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{setup.reason}</Text>
      {setup.message ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{setup.message}</Text> : null}
      {setup.outputTail ? (
        <View style={{ gap: 6 }}>
          <Pressable accessibilityRole="button" onPress={() => setExpanded((value) => !value)}>
            <Text style={{ color: theme.colors.accent, fontSize: 12 }}>
              {expanded ? "Hide output" : "Show output"}
              {setup.truncated ? " (end only)" : ""}
            </Text>
          </Pressable>
          {expanded ? (
            <View style={{ padding: 8, borderRadius: 6, backgroundColor: theme.colors.surface0 }}>
              <Text selectable style={{ color: theme.colors.foreground, fontSize: 11, fontFamily: monoFont }}>
                {setup.outputTail}
              </Text>
            </View>
          ) : null}
        </View>
      ) : null}
    </Section>
  );
}

function FileLists(props: { theme: Theme; record: WarmupRecord; compact: Flag; monoFont: string }) {
  const { theme, record, compact, monoFont } = props;
  const mono = { fontSize: 12, fontFamily: monoFont, flexShrink: 1 } as const;
  return (
    <>
      <Section theme={theme} title={`Copied files (${record.copied.length})`} compact={compact}>
        {record.copied.length === 0 ? (
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
            {record.copyRequested ? "No matching files needed copying." : "Copying was not part of this run."}
          </Text>
        ) : (
          record.copied.map((file) => (
            <View key={file.path} style={{ flexDirection: "row", justifyContent: "space-between", gap: 8 }}>
              <Text selectable style={{ ...mono, color: theme.colors.foreground }}>
                {file.path}
              </Text>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{formatBytes(file.bytes)}</Text>
            </View>
          ))
        )}
      </Section>
      {record.skipped.length > 0 ? (
        <Section theme={theme} title={`Skipped (${record.skipped.length})`} compact={compact}>
          {record.skipped.map((file, index) => (
            <View key={`${file.path}-${index}`} style={{ gap: 2 }}>
              <Text selectable style={{ ...mono, color: theme.colors.foreground }}>
                {file.path}
              </Text>
              <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{file.reason}</Text>
            </View>
          ))}
        </Section>
      ) : null}
      {record.errors.length > 0 ? (
        <Section theme={theme} title={`Errors (${record.errors.length})`} compact={compact}>
          {record.errors.map((error, index) => (
            <View key={`${error.path}-${index}`} style={{ gap: 2 }}>
              {error.path ? (
                <Text selectable style={{ ...mono, color: theme.colors.foreground }}>
                  {error.path}
                </Text>
              ) : null}
              <Text selectable style={{ color: theme.colors.statusDanger, fontSize: 12 }}>
                {error.message}
              </Text>
            </View>
          ))}
        </Section>
      ) : null}
      {record.omittedEntries > 0 ? (
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
          {record.omittedEntries} more entries are not shown.
        </Text>
      ) : null}
    </>
  );
}

function HistoryList(props: { theme: Theme; history: WarmupSummary[]; compact: Flag }) {
  const { theme, history } = props;
  if (history.length === 0) return null;
  return (
    <Section theme={theme} title="Recent runs" compact={props.compact}>
      {history.map((entry) => (
        <View key={entry.runId} style={{ flexDirection: "row", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
          <Text style={{ color: statusColor(theme, entry.status), fontSize: 12 }}>{statusLabel(entry.status)}</Text>
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, flexShrink: 1 }}>
            {`${entry.copiedCount} copied`}
            {entry.errorCount > 0 ? ` · ${entry.errorCount} errors` : ""}
            {entry.setupStatus ? ` · setup ${setupStatusLabel(entry.setupStatus).toLowerCase()}` : ""}
            {` · ${formatTime(entry.finishedAt ?? entry.startedAt)}`}
          </Text>
        </View>
      ))}
    </Section>
  );
}

export function WarmupPanel({ workspaceId, theme, layout }: PluginWorkspacePanelProps) {
  const getStatuses = useRpc(getWarmupStatusesRpc);
  const runWarmup = useRpc(runWarmupRpc);
  const cancelWarmup = useRpc(cancelWarmupRpc);
  const [note, setNote] = useState(null as Note);
  const [busy, setBusy] = useState(null as Busy);
  useStatusRefreshSignal();

  const compact = layout.compact;
  const monoFont = layout.platform === "ios" ? "Menlo" : "monospace";
  const styles = useMemo(
    () => ({
      container: { padding: compact ? 12 : 16, gap: compact ? 10 : 12 },
      muted: { color: theme.colors.foregroundMuted, fontSize: 12 },
    }),
    [theme, compact],
  );

  const query = useQuery({
    queryKey: detailQueryKey(workspaceId),
    queryFn: () => getStatuses({ workspaceId }),
    refetchInterval: FALLBACK_POLL_MS,
  });

  const act = async (kind: Exclude<Busy, null>) => {
    setBusy(kind);
    setNote(null);
    try {
      if (kind === "cancel") {
        const result = await cancelWarmup({ workspaceId });
        if (!result.cancelled) setNote({ tone: "info", text: result.reason ?? "Nothing to cancel." });
      } else {
        const result = await runWarmup(kind === "setup" ? { workspaceId, setupOnly: true } : { workspaceId });
        if (!result.started) setNote({ tone: "error", text: result.reason ?? "Warmup did not start." });
      }
    } catch (error) {
      setNote({ tone: "error", text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(null);
      requestStatusRefresh();
    }
  };

  if (query.status === "pending") return <Loading />;
  if (query.status === "error") {
    return (
      <View style={styles.container}>
        <Text style={{ color: theme.colors.statusDanger, fontSize: 13 }}>Could not load warmup status.</Text>
        <Text style={styles.muted}>{query.error instanceof Error ? query.error.message : String(query.error)}</Text>
        <ActionButton theme={theme} compact={compact} label="Try again" onPress={() => void query.refetch()} />
      </View>
    );
  }

  const detail = query.data.detail;
  const record = detail?.record ?? null;
  const status = record?.status ?? null;
  const running = detail?.running === true || status === "running";
  const sourceCheckout = record?.sourceCheckout ?? detail?.sourceCheckout ?? null;
  const setupCommand = detail?.setupCommand ?? null;

  return (
    <ScrollView contentContainerStyle={styles.container}>
      <View style={{ gap: 4 }}>
        <Text style={{ color: statusColor(theme, status), fontSize: compact ? 18 : 20, fontWeight: "600" }}>
          {statusLabel(status)}
        </Text>
        {record ? (
          <Text style={styles.muted}>
            {record.trigger === "hook" ? "Automatic on worktree creation" : "Manual run"}
            {` · ${formatTime(record.startedAt)}`}
            {record.durationMs !== null ? ` · ${formatDuration(record.durationMs)}` : ""}
          </Text>
        ) : (
          <Text style={styles.muted}>This workspace has not been warmed up since the plugin started.</Text>
        )}
      </View>

      <Section theme={theme} title="Worktree" compact={compact}>
        <Line theme={theme} monoFont={monoFont} label="Branch" value={record?.branch ?? "Unknown"} />
        <Line
          theme={theme}
          monoFont={monoFont}
          mono
          label="Source checkout"
          value={sourceCheckout ?? "None (not a linked worktree)"}
        />
        <Line theme={theme} monoFont={monoFont} mono label="Worktree" value={record?.worktreePath ?? detail?.worktreePath ?? ""} />
        <Line
          theme={theme}
          monoFont={monoFont}
          mono={setupCommand !== null}
          label="Setup command"
          value={setupCommand ? `${setupCommand}${detail?.setupEnabled ? "" : " (not run automatically)"}` : "None detected"}
        />
      </Section>

      <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
        <ActionButton
          theme={theme}
          compact={compact}
          primary
          label={busy === "warmup" ? "Warming up..." : "Warm up now"}
          disabled={busy !== null || !sourceCheckout || detail?.copyFilesEnabled === false}
          onPress={() => void act("warmup")}
        />
        {setupCommand ? (
          <ActionButton
            theme={theme}
            compact={compact}
            label={busy === "setup" ? "Starting..." : "Run setup only"}
            disabled={busy !== null}
            onPress={() => void act("setup")}
          />
        ) : null}
        {running ? (
          <ActionButton
            theme={theme}
            compact={compact}
            label={busy === "cancel" ? "Cancelling..." : "Cancel"}
            disabled={busy === "cancel"}
            onPress={() => void act("cancel")}
          />
        ) : null}
      </View>
      {!sourceCheckout ? (
        <Text style={styles.muted}>Files can only be copied into a linked git worktree from its main checkout.</Text>
      ) : detail?.copyFilesEnabled === false ? (
        <Text style={styles.muted}>Copying local files is turned off in settings.</Text>
      ) : null}
      {note ? (
        <Text style={{ color: note.tone === "error" ? theme.colors.statusDanger : theme.colors.foregroundMuted, fontSize: 12 }}>
          {note.text}
        </Text>
      ) : null}
      {record?.message ? <Text style={styles.muted}>{record.message}</Text> : null}

      {record ? <FileLists theme={theme} record={record} compact={compact} monoFont={monoFont} /> : null}
      {record?.setup ? (
        <SetupSection key={record.runId} theme={theme} setup={record.setup} compact={compact} monoFont={monoFont} />
      ) : null}
      <HistoryList theme={theme} history={detail?.history ?? []} compact={compact} />
    </ScrollView>
  );
}
