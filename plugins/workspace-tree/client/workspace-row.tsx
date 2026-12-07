import type { PluginAgentSnapshot, PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import { useAgent, useAgents, usePaseo, useWorkspace, type AgentRef, type WorkspaceRef } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  agentBadgeState,
  archiveResultError,
  compareStripAgents,
  includeInRoleStrip,
  inferAgentRole,
  MAX_ROLE_PILLS,
  type AgentBadgeKind,
  type RoleMode,
  effectiveTimestamp,
  formatDiffStat,
  formatRelativeTime,
  formatVisibleLabels,
  resolveTitle,
  truncate,
  workspaceKindIcon,
  type WorkspaceRow,
} from "../shared/tree-model";
import {
  CollapsedPill,
  IconButton,
  IndentGuides,
  ProjectMonogram,
  SoftChip,
  StatusDot,
  type Metrics,
  type Theme,
} from "./parts";
import { INDICATOR_LABEL, indicatorColor } from "./theme";

/** How long the archive button waits for its confirming second press. */
const ARCHIVE_CONFIRM_MS = 4000;
const BRANCH_CHARS = 32;

/** Which row details to draw; one object shared by every row. */
export interface RowDisplay {
  readonly showBranch: boolean;
  readonly showDiffStat: boolean;
  readonly showRelativeTime: boolean;
  readonly showStatusLabel: boolean;
  readonly showLabels: boolean;
  readonly showWorkspaceKind: boolean;
  readonly showRowActions: boolean;
  readonly showAgentRoles: RoleMode;
  /** Host labels by host id when host chips are enabled, else null. */
  readonly hostLabels: ReadonlyMap<string, string> | null;
}

// Only rendered fields; the default shallow comparison keeps rows still when other fields change.
const selectRow = (workspace: PluginWorkspaceSnapshot) => ({
  title: resolveTitle(workspace.title, workspace.name),
  branch: workspace.branch,
  indicator: workspace.indicator,
  indicatorLabel: workspace.indicatorLabel,
  projectDisplayName: workspace.projectDisplayName,
  projectKey: workspace.project.key,
  diffStat: workspace.diffStat,
  lastPromptAt: workspace.lastPromptAt,
  statusEnteredAt: workspace.statusEnteredAt,
  createdAt: workspace.createdAt,
  labels: workspace.labels,
  kind: workspace.kind,
  pinnedAt: workspace.pinnedAt,
  archivingAt: workspace.archivingAt,
  hostId: workspace.hostId,
});

function ParentContext({ theme, parentRef, metrics }: { theme: Theme; parentRef: WorkspaceRef; metrics: Metrics }) {
  const title = useWorkspace(parentRef, (workspace) => resolveTitle(workspace.title, workspace.name));
  return (
    <Text
      numberOfLines={1}
      style={{ color: theme.colors.foregroundMuted, fontSize: metrics.metaSize, lineHeight: metrics.metaLineHeight }}
    >
      {`↳ ${title === null ? "Archived parent" : truncate(title, 24)}`}
    </Text>
  );
}

function errorMessage(action: string, error: unknown): string {
  const detail = error instanceof Error && error.message ? `: ${error.message}` : "";
  return `Could not ${action} workspace${detail}`;
}

/** Pin and two-step archive for one workspace. State lives in the row so hover-out keeps a pending confirm. */
function useRowActions(workspaceRef: WorkspaceRef) {
  const paseo = usePaseo();
  const toast = useToast();
  const [pinPending, setPinPending] = useState(false);
  const [archivePending, setArchivePending] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    // Set on every setup so a Strict Mode effect replay does not leave the guard false.
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (!confirming) return;
    const timer = setTimeout(() => setConfirming(false), ARCHIVE_CONFIRM_MS);
    return () => clearTimeout(timer);
  }, [confirming]);

  const setPinned = useCallback(
    async (pinned: boolean) => {
      setPinPending(true);
      try {
        // `ref()` throws synchronously when the host cannot be resolved, so it stays inside the try.
        await paseo.workspaces.ref(workspaceRef).setPinned(pinned);
      } catch (error) {
        toast.error(errorMessage(pinned ? "pin" : "unpin", error));
      } finally {
        if (mounted.current) setPinPending(false);
      }
    },
    [paseo, toast, workspaceRef],
  );

  const archive = useCallback(async () => {
    setConfirming(false);
    setArchivePending(true);
    try {
      const result = await paseo.workspaces.ref(workspaceRef).archive();
      // The daemon reports some failures in the result instead of rejecting.
      const failure = archiveResultError(result);
      if (failure) toast.error(errorMessage("archive", new Error(failure)));
    } catch (error) {
      toast.error(errorMessage("archive", error));
    } finally {
      if (mounted.current) setArchivePending(false);
    }
  }, [paseo, toast, workspaceRef]);

  return {
    pinPending,
    archivePending,
    confirming,
    setPinned,
    archive,
    startConfirm: useCallback(() => setConfirming(true), []),
    cancelConfirm: useCallback(() => setConfirming(false), []),
  };
}

// ---------------------------------------------------------------------------
// Agent role pills

const selectAgentPill = (agent: PluginAgentSnapshot) => {
  const badge = agentBadgeState(agent);
  return { role: inferAgentRole(agent), kind: badge.kind, label: badge.label };
};

function badgeColor(theme: Theme, kind: AgentBadgeKind): string {
  switch (kind) {
    case "permission":
      return theme.colors.statusWarning;
    case "error":
      return theme.colors.statusDanger;
    case "running":
      return theme.colors.accent;
    default:
      return theme.colors.foregroundMuted;
  }
}

function AgentRolePill({
  theme,
  metrics,
  agentRef,
  onOpenAgent,
}: {
  theme: Theme;
  metrics: Metrics;
  agentRef: AgentRef;
  onOpenAgent(ref: AgentRef): void;
}) {
  const pill = useAgent(agentRef, selectAgentPill);
  if (!pill) return null;
  const color = badgeColor(theme, pill.kind);
  const text = pill.label ? `${pill.role} · ${pill.label}` : pill.role;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Open ${pill.role} agent${pill.label ? `, ${pill.label}` : pill.kind === "running" ? ", running" : ""}`}
      hitSlop={metrics.hitSlop}
      onPress={() => onOpenAgent(agentRef)}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        maxWidth: 150,
        flexShrink: 1,
        minWidth: 0,
        paddingHorizontal: 6,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: pill.kind === "idle" ? theme.colors.border : color,
        backgroundColor: pressed ? theme.colors.surface2 : theme.colors.surface1,
      })}
    >
      <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: color }} />
      <Text
        numberOfLines={1}
        style={{ flexShrink: 1, color: theme.colors.foreground, fontSize: 10.5, lineHeight: metrics.metaLineHeight }}
      >
        {text}
      </Text>
    </Pressable>
  );
}

/** Agents working in one workspace, most urgent first. Mounted only when roles are enabled. */
function WorkspaceRoleStrip({
  theme,
  metrics,
  workspaceKey,
  mode,
  indent,
  onOpenAgent,
}: {
  theme: Theme;
  metrics: Metrics;
  workspaceKey: string;
  mode: RoleMode;
  indent: number;
  onOpenAgent(ref: AgentRef): void;
}) {
  const query = useMemo(
    () => ({
      where: (agent: PluginAgentSnapshot) => includeInRoleStrip(agent, workspaceKey, mode),
      orderBy: compareStripAgents,
    }),
    [workspaceKey, mode],
  );
  const agents = useAgents(query);
  if (agents.length === 0) return null;
  const visible = agents.slice(0, MAX_ROLE_PILLS);
  const overflow = agents.length - visible.length;
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        flexWrap: "wrap",
        gap: 5,
        marginTop: metrics.lineGap,
        paddingLeft: indent,
      }}
    >
      {visible.map((ref) => (
        <AgentRolePill key={ref.key} theme={theme} metrics={metrics} agentRef={ref} onOpenAgent={onOpenAgent} />
      ))}
      {overflow > 0 ? (
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 10.5, lineHeight: metrics.metaLineHeight }}>
          {`+${overflow}`}
        </Text>
      ) : null}
    </View>
  );
}

export interface WorkspaceRowProps {
  theme: Theme;
  metrics: Metrics;
  compact: boolean;
  workspaceRef: WorkspaceRef;
  active: boolean;
  display: RowDisplay;
  /** Shared minute ticker for relative times. */
  now: number;
  onOpen(ref: WorkspaceRef): void;
  onOpenAgent(ref: AgentRef): void;
  /** Tree rows only. */
  row?: WorkspaceRow;
  onToggle?(key: string): void;
  /** Pinned and search rows get a project kicker line; pinned rows skip the pin mark. */
  context?: "tree" | "pinned" | "search";
  /** Search rows: the parent to name under the title. Null: archived parent. */
  parent?: WorkspaceRef | null;
}

/**
 * A calm card row: an optional kicker (project, time), the title as the hero line, and a muted
 * meta line. Only active or urgent states get color; settled workspaces show no status dot.
 */
export const WorkspaceRowView = memo(function WorkspaceRowView({
  theme,
  metrics,
  compact,
  workspaceRef,
  active,
  display,
  now,
  onOpen,
  onOpenAgent,
  row,
  onToggle,
  context = "tree",
  parent,
}: WorkspaceRowProps) {
  const workspace = useWorkspace(workspaceRef, selectRow);
  const actions = useRowActions(workspaceRef);
  const [hovered, setHovered] = useState(false);
  const [touchActions, setTouchActions] = useState(false);
  if (!workspace) return null;

  const inTree = context === "tree";
  const nested = (row?.indent ?? 0) > 0;
  const hasChildren = (row?.childCount ?? 0) > 0;
  const archiving = workspace.archivingAt !== null || actions.archivePending;
  const pinned = workspace.pinnedAt !== null;
  const statusText = workspace.indicatorLabel ?? INDICATOR_LABEL[workspace.indicator];
  const urgent = workspace.indicator !== "done";
  const dotIndicator = archiving ? "attention" : urgent ? workspace.indicator : null;
  const kicker = !inTree || !!row?.crossProject;
  const hostLabel = kicker && display.hostLabels ? (display.hostLabels.get(workspace.hostId) ?? null) : null;
  const branchShown = display.showBranch && !!workspace.branch && workspace.branch !== workspace.title;
  const kindIcon = display.showWorkspaceKind ? workspaceKindIcon(workspace.kind) : null;
  const diff = display.showDiffStat ? formatDiffStat(workspace.diffStat) : null;
  const labels = display.showLabels ? formatVisibleLabels(workspace.labels) : { visible: [], overflow: 0 };
  const statusShown = archiving || (display.showStatusLabel && urgent);
  const metaLeft = statusShown || branchShown || !!hostLabel;
  const metaRight = !!diff || labels.visible.length > 0;
  const time = display.showRelativeTime ? formatRelativeTime(effectiveTimestamp(workspace), now) : null;

  // Hover reveals actions on desktop; touch layouts show them on the open row or after a long press.
  const showActions =
    display.showRowActions && (actions.confirming || (compact ? active || touchActions : hovered));

  const meta = { color: theme.colors.foregroundMuted, fontSize: metrics.metaSize, lineHeight: metrics.metaLineHeight };
  const titleSize = nested ? metrics.childTitleSize : metrics.rootTitleSize;

  const actionButtons = actions.confirming ? (
    <>
      <IconButton
        theme={theme}
        metrics={metrics}
        icon="Check"
        label="Confirm archive"
        color={theme.colors.statusDanger}
        onPress={() => void actions.archive()}
        disabled={archiving}
        size={13}
      />
      <IconButton theme={theme} metrics={metrics} icon="X" label="Cancel archive" onPress={actions.cancelConfirm} size={13} />
    </>
  ) : (
    <>
      <IconButton
        theme={theme}
        metrics={metrics}
        icon={pinned ? "PinOff" : "Pin"}
        label={pinned ? "Unpin workspace" : "Pin workspace"}
        onPress={() => void actions.setPinned(!pinned)}
        disabled={actions.pinPending || archiving}
        size={13}
      />
      <IconButton
        theme={theme}
        metrics={metrics}
        icon="Archive"
        label="Archive workspace"
        onPress={actions.startConfirm}
        disabled={archiving}
        size={13}
      />
    </>
  );

  /** Time or actions; sits on the kicker when there is one, else on the title line. */
  const trailing = showActions ? (
    <View style={{ flexDirection: "row", alignItems: "center", marginVertical: compact ? 0 : -4 }}>{actionButtons}</View>
  ) : time ? (
    <Text style={meta}>{time}</Text>
  ) : null;

  const pill = row?.collapsed ? (
    <CollapsedPill theme={theme} count={row.descendantCount} rollup={row.rollup} containsActive={row.containsActive} />
  ) : null;

  return (
    <View style={{ flexDirection: "row", marginHorizontal: 6 }}>
      <IndentGuides theme={theme} count={row?.indent ?? 0} step={metrics.indentStep} />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${workspace.title}, ${archiving ? "Archiving" : statusText}${pinned ? ", pinned" : ""}`}
        accessibilityState={{ selected: active }}
        onPress={() => onOpen(workspaceRef)}
        onLongPress={compact && display.showRowActions ? () => setTouchActions((value) => !value) : undefined}
        onHoverIn={() => setHovered(true)}
        onHoverOut={() => setHovered(false)}
        style={({ pressed }) => ({
          flex: 1,
          minWidth: 0,
          minHeight: nested ? metrics.childCardMinHeight : metrics.rootCardMinHeight,
          justifyContent: "center",
          marginVertical: nested ? metrics.childMarginVertical : metrics.rootMarginVertical,
          paddingVertical: nested ? metrics.childPaddingVertical : metrics.rootPaddingVertical,
          paddingHorizontal: metrics.rowPaddingHorizontal,
          borderRadius: 8,
          // Context rows (ancestors kept for a quick filter) recede; the open row never does.
          opacity: archiving ? 0.65 : row?.contextOnly && !active ? 0.55 : 1,
          backgroundColor: active || pressed ? theme.colors.surface2 : hovered ? theme.colors.surface1 : "transparent",
        })}
      >
        {kicker ? (
          <View style={{ flexDirection: "row", alignItems: "center", gap: 6, marginBottom: metrics.lineGap }}>
            <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 5 }}>
              <ProjectMonogram
                name={workspace.projectDisplayName}
                colorKey={workspace.projectKey}
                size={metrics.kickerMonogramSize}
              />
              <Text numberOfLines={1} style={{ ...meta, flexShrink: 1 }}>
                {workspace.projectDisplayName}
              </Text>
            </View>
            {trailing}
          </View>
        ) : null}

        <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
          {inTree ? (
            <View style={{ width: metrics.disclosureWidth, alignItems: "center", justifyContent: "center" }}>
              {hasChildren && row && onToggle ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={row.collapsed ? `Expand ${workspace.title}` : `Collapse ${workspace.title}`}
                  hitSlop={metrics.hitSlop}
                  onPress={() => onToggle(row.workspaceKey)}
                  style={{
                    width: metrics.disclosureWidth,
                    minHeight: metrics.titleLineHeight,
                    alignItems: "center",
                    justifyContent: "center",
                  }}
                >
                  <Icon
                    name={row.collapsed ? "ChevronRight" : "ChevronDown"}
                    size={metrics.iconSize}
                    color={theme.colors.foregroundMuted}
                  />
                </Pressable>
              ) : dotIndicator ? (
                <StatusDot theme={theme} indicator={dotIndicator} />
              ) : null}
            </View>
          ) : null}
          {dotIndicator && (!inTree || hasChildren) ? <StatusDot theme={theme} indicator={dotIndicator} /> : null}
          <Text
            numberOfLines={1}
            style={{
              flexShrink: 1,
              color: theme.colors.foreground,
              fontSize: titleSize,
              lineHeight: metrics.titleLineHeight,
              fontWeight: active ? "600" : "500",
            }}
          >
            {workspace.title}
          </Text>
          {pinned && context !== "pinned" ? <Icon name="Pin" size={10} color={theme.colors.foregroundMuted} /> : null}
          {row?.detached === "archived" ? <Text style={meta}>↳ archived</Text> : null}
          <View style={{ flex: 1 }} />
          {pill}
          {kicker ? null : trailing}
        </View>

        {parent !== undefined ? (
          <View style={{ marginTop: metrics.lineGap }}>
            {parent === null ? (
              <Text numberOfLines={1} style={meta}>
                ↳ Archived parent
              </Text>
            ) : (
              <ParentContext theme={theme} parentRef={parent} metrics={metrics} />
            )}
          </View>
        ) : null}

        {metaLeft || metaRight ? (
          <View
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
              marginTop: metrics.lineGap,
              paddingLeft: inTree ? metrics.disclosureWidth + 6 : 0,
            }}
          >
            <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 8, overflow: "hidden" }}>
              {archiving ? (
                <Text numberOfLines={1} style={{ ...meta, color: theme.colors.statusWarning }}>
                  Archiving…
                </Text>
              ) : statusShown ? (
                <Text numberOfLines={1} style={{ ...meta, color: indicatorColor(theme, workspace.indicator) }}>
                  {statusText}
                </Text>
              ) : null}
              {branchShown ? (
                <View style={{ flexDirection: "row", alignItems: "center", gap: 3, flexShrink: 1, minWidth: 0 }}>
                  {kindIcon ? <Icon name={kindIcon} size={11} color={theme.colors.foregroundMuted} /> : null}
                  <Text numberOfLines={1} style={{ ...meta, flexShrink: 1 }}>
                    {truncate(workspace.branch ?? "", BRANCH_CHARS)}
                  </Text>
                </View>
              ) : null}
              {hostLabel ? (
                <View style={{ flexDirection: "row", alignItems: "center", gap: 3, flexShrink: 1, minWidth: 0 }}>
                  <Icon name="Monitor" size={11} color={theme.colors.foregroundMuted} />
                  <Text numberOfLines={1} style={{ ...meta, flexShrink: 1 }}>
                    {hostLabel}
                  </Text>
                </View>
              ) : null}
            </View>
            {metaRight ? (
              <View style={{ flexDirection: "row", alignItems: "center", gap: 5, flexShrink: 1, maxWidth: "55%", minWidth: 0 }}>
                {diff?.additions ? <Text style={{ ...meta, color: theme.colors.statusSuccess, flexShrink: 0 }}>{diff.additions}</Text> : null}
                {diff?.deletions ? <Text style={{ ...meta, color: theme.colors.statusDanger, flexShrink: 0 }}>{diff.deletions}</Text> : null}
                {labels.visible.map((label) => (
                  <SoftChip key={label} theme={theme} label={label} />
                ))}
                {labels.overflow > 0 ? <SoftChip theme={theme} label={`+${labels.overflow}`} /> : null}
              </View>
            ) : null}
          </View>
        ) : null}

        {display.showAgentRoles !== "never" ? (
          <WorkspaceRoleStrip
            theme={theme}
            metrics={metrics}
            workspaceKey={workspaceRef.key}
            mode={display.showAgentRoles}
            indent={inTree ? metrics.disclosureWidth + 6 : 0}
            onOpenAgent={onOpenAgent}
          />
        ) : null}
      </Pressable>
    </View>
  );
});
