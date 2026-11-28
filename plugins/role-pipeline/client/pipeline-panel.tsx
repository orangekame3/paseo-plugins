import { useRpc, type PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { Icon, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  cancelPipelineRpc,
  handoffGitOpsRpc,
  MAX_INSTRUCTIONS_CHARS,
  MAX_TASK_CHARS,
  runFixRoundRpc,
  startPipelineRpc,
  type PipelineRun,
  type StartPipelineResult,
} from "../shared/contracts";
import {
  availableActions,
  elapsedMs,
  formatDuration,
  isActiveStatus,
  MODE_LABELS,
  roundLabel,
  STATUS_LABELS,
  STATUS_TONES,
} from "../shared/presentation";
import { ActionButton, FindingsBox, StatusBadge, StepStrip, WorkerChips } from "./components";
import { toneColor } from "./theme";
import { useWorkspacePipelines } from "./pipeline-store";
import { useNow } from "./use-pipelines";

// Named aliases keep generic arguments capitalized for the mobile-compatibility audit.
type Message = string | null;
type Busy = string | null;
type RunId = string | null;

export function PipelinePanel({ workspaceId, theme, layout, host, navigation }: PluginWorkspacePanelProps) {
  const { runs, status: feedStatus } = useWorkspacePipelines(workspaceId);
  const startPipeline = useRpc(startPipelineRpc);
  const runFixRound = useRpc(runFixRoundRpc);
  const handoffGitOps = useRpc(handoffGitOpsRpc);
  const cancelPipeline = useRpc(cancelPipelineRpc);

  const [qaFocus, setQaFocus] = useState("");
  const [shipTask, setShipTask] = useState("");
  const [gitOpsInstructions, setGitOpsInstructions] = useState("");
  const [busy, setBusy] = useState(null as Busy);
  const [error, setError] = useState(null as Message);
  const [selectedRunId, setSelectedRunId] = useState(null as RunId);
  const [showFullSummary, setShowFullSummary] = useState(false);

  const latest = runs[0] ?? null;
  const latestNonGitOps = runs.find((run) => run.mode !== "gitops") ?? null;
  const shown = (selectedRunId ? runs.find((run) => run.runId === selectedRunId) : null) ?? latest;
  const actions = availableActions(latest, latestNonGitOps);
  const now = useNow(!!shown && isActiveStatus(shown.status));
  const pad = layout.compact ? 12 : 16;

  const openAgent = navigation?.openAgent
    ? (agentId: string) => navigation.openAgent({ agentId, serverId: host.id })
    : undefined;

  const styles = useMemo(
    () => ({
      section: {
        gap: 8,
        padding: layout.compact ? 10 : 12,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: theme.colors.border,
        backgroundColor: theme.colors.surface1,
      },
      heading: { color: theme.colors.foreground, fontSize: 14, fontWeight: "600" as const },
      label: { color: theme.colors.foreground, fontSize: 13, fontWeight: "600" as const },
      muted: { color: theme.colors.foregroundMuted, fontSize: 12 },
      input: {
        color: theme.colors.foreground,
        backgroundColor: theme.colors.surface2,
        borderColor: theme.colors.border,
        borderWidth: 1,
        borderRadius: 6,
        paddingHorizontal: 10,
        paddingVertical: 8,
        fontSize: 13,
        minHeight: 38,
      },
    }),
    [theme, layout.compact],
  );

  async function act(key: string, work: () => Promise<StartPipelineResult | { cancelled: boolean; reason?: string }>, onStarted?: () => void) {
    setBusy(key);
    setError(null);
    try {
      const result = await work();
      const ok = "started" in result ? result.started : result.cancelled;
      if (!ok) setError(result.reason ?? "The pipeline did not start.");
      else {
        setSelectedRunId(null);
        setShowFullSummary(false);
        onStarted?.();
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(null);
    }
  }

  const disabled = busy !== null;

  return (
    <ScrollView contentContainerStyle={{ padding: pad, gap: 12 }} keyboardShouldPersistTaps="handled">
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Icon name="Workflow" size={16} color={theme.colors.accent} />
        <Text style={styles.heading}>Role Pipeline</Text>
        {feedStatus === "connecting" ? <Text style={styles.muted}>Connecting...</Text> : null}
        {feedStatus === "error" ? <Text style={{ ...styles.muted, color: theme.colors.statusDanger }}>Live updates unavailable</Text> : null}
      </View>

      {error ? (
        <View style={{ ...styles.section, borderColor: theme.colors.statusDanger }}>
          <Text style={{ color: theme.colors.statusDanger, fontSize: 13 }}>{error}</Text>
        </View>
      ) : null}

      {shown ? (
        <RunSummary
          run={shown}
          now={now}
          theme={theme}
          compact={layout.compact}
          styles={styles}
          isLatest={shown === latest}
          showFull={showFullSummary}
          onToggleFull={() => setShowFullSummary((value) => !value)}
          onOpenAgent={openAgent}
          onBackToLatest={() => setSelectedRunId(null)}
        />
      ) : (
        <View style={styles.section}>
          <Text style={styles.label}>No pipeline runs yet</Text>
          <Text style={styles.muted}>
            Run QA to review the current changes, or Ship to implement a task, review it, and loop on fixes until it is ready for Git Ops.
          </Text>
        </View>
      )}

      {actions.attention ? (
        <View style={{ ...styles.section, borderColor: theme.colors.statusWarning }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Icon name="Hand" size={14} color={theme.colors.statusWarning} />
            <Text style={{ ...styles.label, color: theme.colors.statusWarning }}>A worker is waiting for you</Text>
          </View>
          <Text style={styles.muted}>
            {latest?.message ?? "Open the worker to answer its permission request."} The workspace stays reserved until the worker finishes or you cancel.
          </Text>
          {openAgent ? (
            <ActionButton label="Open worker" icon="ArrowUpRight" theme={theme} onPress={() => openAgent(actions.attention!)} />
          ) : null}
        </View>
      ) : null}

      {actions.unresolved ? (
        <View style={{ ...styles.section, borderColor: theme.colors.statusWarning }}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            <Icon name="Lock" size={14} color={theme.colors.statusWarning} />
            <Text style={{ ...styles.label, color: theme.colors.statusWarning }}>Workspace locked</Text>
          </View>
          <Text style={styles.muted}>
            Worker {actions.unresolved} may still be running because stopping it was not confirmed. New runs are blocked until it is idle. Stop it in Paseo, or try again here.
          </Text>
          {openAgent ? (
            <ActionButton label="Open worker" icon="ArrowUpRight" theme={theme} onPress={() => openAgent(actions.unresolved!)} />
          ) : null}
        </View>
      ) : null}

      {actions.canCancel ? (
        <ActionButton
          label={busy === "cancel" ? "Stopping..." : actions.unresolved ? "Try to stop worker again" : "Cancel"}
          icon="Square"
          tone="danger"
          theme={theme}
          disabled={disabled}
          onPress={() => void act("cancel", () => cancelPipeline({ workspaceId }))}
        />
      ) : null}

      {actions.canFix ? (
        <View style={styles.section}>
          <Text style={styles.label}>Fix round</Text>
          <Text style={styles.muted}>Sends the findings to the Implementer, then asks the Reviewer & QA to check again.</Text>
          <ActionButton
            label={busy === "fix" ? "Starting..." : "Run fix round"}
            icon="Wrench"
            theme={theme}
            disabled={disabled}
            onPress={() => void act("fix", () => runFixRound({ workspaceId }))}
          />
        </View>
      ) : null}

      {actions.canHandOff ? (
        <View style={{ ...styles.section, borderColor: theme.colors.statusSuccess }}>
          <Text style={styles.label}>Hand off to Git Ops</Text>
          <Text style={styles.muted}>
            Starts the Git Ops worker with the approved summary. It does only the Git steps you describe and never pushes unless you ask.
          </Text>
          <TextInput
            value={gitOpsInstructions}
            onChangeText={setGitOpsInstructions}
            placeholder="Optional, for example: commit and push to a new branch"
            placeholderTextColor={theme.colors.foregroundMuted}
            maxLength={MAX_INSTRUCTIONS_CHARS}
            multiline
            style={styles.input}
            editable={!disabled}
          />
          <ActionButton
            label={busy === "gitops" ? "Handing off..." : "Hand off to Git Ops"}
            icon="GitBranch"
            theme={theme}
            disabled={disabled}
            onPress={() =>
              void act(
                "gitops",
                () => handoffGitOps({ workspaceId, instructions: gitOpsInstructions.trim() || undefined }),
                () => setGitOpsInstructions(""),
              )
            }
          />
        </View>
      ) : null}

      {actions.canStart ? (
        <>
          <View style={styles.section}>
            <Text style={styles.label}>QA review</Text>
            <Text style={styles.muted}>The Reviewer & QA reviews the uncommitted changes, runs checks, and gives a verdict.</Text>
            <TextInput
              value={qaFocus}
              onChangeText={setQaFocus}
              placeholder="Optional focus, for example: error handling in the API layer"
              placeholderTextColor={theme.colors.foregroundMuted}
              maxLength={MAX_TASK_CHARS}
              multiline
              style={styles.input}
              editable={!disabled}
            />
            <ActionButton
              label={busy === "qa" ? "Starting..." : "Run QA"}
              icon="ShieldCheck"
              theme={theme}
              disabled={disabled}
              onPress={() => void act("qa", () => startPipeline({ mode: "qa", workspaceId, task: qaFocus.trim() || undefined }))}
            />
          </View>

          <View style={styles.section}>
            <Text style={styles.label}>Ship a task</Text>
            <Text style={styles.muted}>Implement, review, and fix until approved. Stops at Ready for Git Ops.</Text>
            <TextInput
              value={shipTask}
              onChangeText={setShipTask}
              placeholder="Describe the task"
              placeholderTextColor={theme.colors.foregroundMuted}
              maxLength={MAX_TASK_CHARS}
              multiline
              style={{ ...styles.input, minHeight: 64 }}
              editable={!disabled}
            />
            <ActionButton
              label={busy === "ship" ? "Starting..." : "Run Ship"}
              icon="Rocket"
              theme={theme}
              disabled={disabled || !shipTask.trim()}
              onPress={() =>
                void act("ship", () => startPipeline({ mode: "ship", workspaceId, task: shipTask.trim() }), () => setShipTask(""))
              }
            />
          </View>
        </>
      ) : null}

      {runs.length > 1 ? (
        <View style={styles.section}>
          <Text style={styles.label}>Recent runs</Text>
          {runs.map((run) => (
            <HistoryRow
              key={run.runId}
              run={run}
              selected={run.runId === shown?.runId}
              theme={theme}
              onPress={() => {
                setSelectedRunId(run === latest ? null : run.runId);
                setShowFullSummary(false);
              }}
            />
          ))}
        </View>
      ) : null}
    </ScrollView>
  );
}

interface RunSummaryProps {
  run: PipelineRun;
  now: number;
  theme: PluginWorkspacePanelProps["theme"];
  compact: boolean;
  styles: { section: object; label: object; muted: object };
  isLatest: boolean;
  showFull: boolean;
  onToggleFull: () => void;
  onOpenAgent?: (agentId: string) => void;
  onBackToLatest: () => void;
}

function RunSummary({ run, now, theme, compact, styles, isLatest, showFull, onToggleFull, onOpenAgent, onBackToLatest }: RunSummaryProps) {
  const duration = formatDuration(elapsedMs(run, now));
  const round = roundLabel(run);
  const meta = [MODE_LABELS[run.mode], round, duration].filter((part): part is string => Boolean(part));
  const accent = toneColor(STATUS_TONES[run.status], theme);
  return (
    <View style={{ ...styles.section, borderLeftWidth: 3, borderLeftColor: accent }}>
      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
        <StatusBadge run={run} theme={theme} />
        <Text style={styles.muted}>{meta.join(" · ")}</Text>
      </View>
      <StepStrip run={run} theme={theme} compact={compact} />
      {run.task ? (
        <Text style={{ color: theme.colors.foreground, fontSize: 13 }} numberOfLines={3}>
          {run.task}
        </Text>
      ) : null}
      {run.message ? <Text style={styles.muted}>{run.message}</Text> : null}
      <WorkerChips workers={run.workers} theme={theme} onOpen={onOpenAgent} />
      {run.summary ? (
        <View style={{ gap: 4 }}>
          <Text style={styles.label}>{run.mode === "gitops" ? "Git Ops reply" : "Findings"}</Text>
          <FindingsBox text={run.summary} theme={theme} collapsedLines={showFull ? undefined : 8} />
          <Pressable accessibilityRole="button" onPress={onToggleFull} hitSlop={8} style={{ alignSelf: "flex-start" }}>
            <Text style={{ color: theme.colors.accent, fontSize: 12 }}>{showFull ? "Show less" : "Show all"}</Text>
          </Pressable>
        </View>
      ) : null}
      {!isLatest ? (
        <Pressable accessibilityRole="button" onPress={onBackToLatest} hitSlop={8} style={{ alignSelf: "flex-start" }}>
          <Text style={{ color: theme.colors.accent, fontSize: 12 }}>Back to latest run</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function HistoryRow({
  run,
  selected,
  theme,
  onPress,
}: {
  run: PipelineRun;
  selected: boolean;
  theme: PluginWorkspacePanelProps["theme"];
  onPress: () => void;
}) {
  const color = toneColor(STATUS_TONES[run.status], theme);
  const when = new Date(run.startedAt);
  const time = Number.isFinite(when.getTime()) ? when.toLocaleString() : run.startedAt;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      accessibilityLabel={`${MODE_LABELS[run.mode]}, ${STATUS_LABELS[run.status]}`}
      onPress={onPress}
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingVertical: 6,
        paddingHorizontal: 6,
        borderRadius: 6,
        backgroundColor: selected ? theme.colors.surface2 : "transparent",
      }}
    >
      <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: color }} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text style={{ color: theme.colors.foreground, fontSize: 12 }} numberOfLines={1}>
          {MODE_LABELS[run.mode]}: {STATUS_LABELS[run.status]}
          {run.task ? ` · ${run.task}` : ""}
        </Text>
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }}>{time}</Text>
      </View>
    </Pressable>
  );
}
