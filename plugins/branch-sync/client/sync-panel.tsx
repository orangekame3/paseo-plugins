import { useRpc, type PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { Loading, ScrollView } from "@getpaseo/plugin/client/ui";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { getStatusRpc, syncNowRpc, type SyncRecord, type SyncStatus, type SyncTrigger } from "../shared/contracts";
import { describeRecord, formatTime, statusLabel } from "../shared/presentation";
import { detailQueryKey, requestStatusRefresh, useStatusRefreshSignal } from "./signals";

type Theme = PluginWorkspacePanelProps["theme"];
type Note = { tone: "error" | "info"; text: string } | null;
type Flag = boolean;

// Live updates drive refreshes; this slow poll only covers missed events after a reconnect.
const FALLBACK_POLL_MS = 30_000;

const TRIGGER_LABELS: Record<SyncTrigger, string> = {
  "branch-off": "Automatic, new branch worktree",
  "checkout-branch": "Automatic, branch checkout worktree",
  directory: "Automatic, local workspace",
  manual: "Manual sync",
};

function statusColor(theme: Theme, status: SyncStatus | null): string {
  switch (status) {
    case "synced":
    case "up-to-date":
      return theme.colors.statusSuccess;
    case "behind":
    case "behind-dirty":
      return theme.colors.statusWarning;
    case "local-ahead":
      return theme.colors.accent;
    case "diverged":
    case "fetch-failed":
    case "error":
      return theme.colors.statusDanger;
    default:
      return theme.colors.foregroundMuted;
  }
}

function Line(props: { theme: Theme; label: string; value: string; monoFont?: string }) {
  const { theme } = props;
  return (
    <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, minWidth: 96 }}>{props.label}</Text>
      <Text selectable style={{ color: theme.colors.foreground, fontSize: 12, flexShrink: 1, fontFamily: props.monoFont }}>
        {props.value}
      </Text>
    </View>
  );
}

function Details(props: { theme: Theme; record: SyncRecord; compact: Flag; monoFont: string }) {
  const { theme, record, monoFont } = props;
  const remote = record.remote && record.remoteBranch ? `${record.remote}/${record.remoteBranch}` : "None";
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
      <Line theme={theme} label="Branch" value={record.branch ?? "Unknown"} monoFont={monoFont} />
      <Line theme={theme} label="Remote" value={remote} monoFont={monoFont} />
      <Line theme={theme} label="Ahead / behind" value={`${record.aheadCount} / ${record.behindCount}`} />
      {record.trigger === "branch-off" ? (
        <Line
          theme={theme}
          label="Local base"
          value={record.localBaseUpdated ? "Fast-forwarded" : record.localBaseDirty ? "Left alone, local changes" : "Not changed"}
        />
      ) : null}
      <Line theme={theme} label="Path" value={record.path} monoFont={monoFont} />
    </View>
  );
}

export function SyncPanel({ workspaceId, theme, layout }: PluginWorkspacePanelProps) {
  const getStatus = useRpc(getStatusRpc);
  const syncNow = useRpc(syncNowRpc);
  const [note, setNote] = useState(null as Note);
  const [busy, setBusy] = useState(false as Flag);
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
    queryFn: () => getStatus({ workspaceId }),
    refetchInterval: FALLBACK_POLL_MS,
  });

  const runSync = async () => {
    setBusy(true);
    setNote(null);
    try {
      const result = await syncNow({ workspaceId });
      if (!result.ok) setNote({ tone: "error", text: result.reason ?? "Sync failed." });
    } catch (error) {
      setNote({ tone: "error", text: error instanceof Error ? error.message : String(error) });
    } finally {
      setBusy(false);
      requestStatusRefresh();
    }
  };

  if (query.status === "pending") return <Loading />;
  if (query.status === "error") {
    return (
      <View style={styles.container}>
        <Text style={{ color: theme.colors.statusDanger, fontSize: 13 }}>Could not load sync status.</Text>
        <Text style={styles.muted}>{query.error instanceof Error ? query.error.message : String(query.error)}</Text>
      </View>
    );
  }

  const record = query.data.detail;
  const status = record?.status ?? null;

  return (
    <ScrollView contentContainerStyle={styles.container}>
      <View style={{ gap: 4 }}>
        <Text style={{ color: statusColor(theme, status), fontSize: compact ? 18 : 20, fontWeight: "600" }}>
          {statusLabel(status)}
        </Text>
        <Text style={styles.muted}>
          {record
            ? `${TRIGGER_LABELS[record.trigger]} · ${formatTime(record.at)}`
            : "This workspace has not been synced since the plugin started."}
        </Text>
      </View>

      {record ? (
        <Text selectable style={{ color: theme.colors.foreground, fontSize: 13 }}>
          {describeRecord(record)}
        </Text>
      ) : null}

      <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Sync now"
          disabled={busy}
          onPress={() => void runSync()}
          style={({ pressed }) => ({
            paddingHorizontal: compact ? 10 : 14,
            paddingVertical: compact ? 6 : 8,
            borderRadius: 6,
            borderWidth: 1,
            borderColor: theme.colors.accent,
            backgroundColor: theme.colors.accent,
            opacity: busy ? 0.5 : pressed ? 0.8 : 1,
          })}
        >
          <Text style={{ color: theme.colors.accentForeground, fontSize: 13 }}>{busy ? "Syncing..." : "Sync now"}</Text>
        </Pressable>
      </View>
      <Text style={styles.muted}>
        Fetches the current branch and fast-forwards it when it is behind and has no local changes.
      </Text>
      {note ? (
        <Text style={{ color: note.tone === "error" ? theme.colors.statusDanger : theme.colors.foregroundMuted, fontSize: 12 }}>
          {note.text}
        </Text>
      ) : null}

      {record ? <Details theme={theme} record={record} compact={compact} monoFont={monoFont} /> : null}
    </ScrollView>
  );
}
