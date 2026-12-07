import type { PluginAgentSnapshot, PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import { useAgent, useAgents, usePaseo, useWorkspace, type AgentRef, type WorkspaceRef } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Pressable, Text, View, type LayoutChangeEvent } from "react-native";
import {
  agentBadgeState,
  archiveCascadeTargets,
  archiveResultError,
  cascadeActionLabel,
  formatBatchError,
  pinCascadeTargets,
  runBatch,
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
  useHoverRelay,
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

/** A descendant a row action cascades to. */
export interface CascadeTarget {
  readonly ref: WorkspaceRef;
  readonly pinned: boolean;
}

/** Shared by every leaf row so `memo` sees a stable prop. */
export const NO_DESCENDANTS: readonly CascadeTarget[] = [];

/**
 * Pin and two-step archive for one workspace and its descendants (`descendants` in post-order).
 * State lives in the row so hover-out keeps a pending confirm.
 */
function useRowActions(workspaceRef: WorkspaceRef, descendants: readonly CascadeTarget[]) {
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
        const targets = pinCascadeTargets({ ref: workspaceRef, pinned: !pinned }, descendants, pinned);
        // `ref()` throws synchronously when the host cannot be resolved; `runBatch` catches that too.
        const failures = await runBatch(
          targets,
          async (target) => {
            await paseo.workspaces.ref(target.ref).setPinned(pinned);
          },
          { concurrent: true },
        );
        const message = formatBatchError(pinned ? "pin" : "unpin", targets.length, failures);
        if (message) toast.error(message);
      } finally {
        if (mounted.current) setPinPending(false);
      }
    },
    [paseo, toast, workspaceRef, descendants],
  );

  const archive = useCallback(async () => {
    setConfirming(false);
    setArchivePending(true);
    try {
      // Children first, parent last, one at a time, so a failure never leaves children detached.
      const targets = archiveCascadeTargets(workspaceRef, descendants.map((target) => target.ref));
      const failures = await runBatch(targets, async (ref) =>
        // The daemon reports some failures in the result instead of rejecting.
        archiveResultError(await paseo.workspaces.ref(ref).archive()),
      );
      const message = formatBatchError("archive", targets.length, failures);
      if (message) toast.error(message);
    } finally {
      if (mounted.current) setArchivePending(false);
    }
  }, [paseo, toast, workspaceRef, descendants]);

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
  onHoverIn,
  onHoverOut,
}: {
  theme: Theme;
  metrics: Metrics;
  agentRef: AgentRef;
  onOpenAgent(ref: AgentRef): void;
  onHoverIn?(): void;
  onHoverOut?(): void;
}) {
  const pill = useAgent(agentRef, selectAgentPill);
  const hoverRelay = useHoverRelay(onHoverIn, onHoverOut);
  if (!pill) return null;
  const color = badgeColor(theme, pill.kind);
  const text = pill.label ? `${pill.role} · ${pill.label}` : pill.role;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Open ${pill.role} agent${pill.label ? `, ${pill.label}` : pill.kind === "running" ? ", running" : ""}`}
      hitSlop={metrics.hitSlop}
      onPress={(event) => {
        event?.stopPropagation?.();
        onOpenAgent(agentRef);
      }}
      {...hoverRelay}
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
  paddingBottom,
  onOpenAgent,
  onHoverIn,
  onHoverOut,
}: {
  theme: Theme;
  metrics: Metrics;
  workspaceKey: string;
  mode: RoleMode;
  indent: number;
  /** The card's bottom padding; the strip owns it when it renders. */
  paddingBottom: number;
  onOpenAgent(ref: AgentRef): void;
  onHoverIn?(): void;
  onHoverOut?(): void;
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
        // Pulled up into the card's bottom padding so it sits a line gap under the meta line.
        marginTop: metrics.lineGap - paddingBottom,
        paddingBottom,
        paddingLeft: metrics.rowPaddingHorizontal + indent,
        paddingRight: metrics.rowPaddingHorizontal,
      }}
    >
      {visible.map((ref) => (
        <AgentRolePill
          key={ref.key}
          theme={theme}
          metrics={metrics}
          agentRef={ref}
          onOpenAgent={onOpenAgent}
          onHoverIn={onHoverIn}
          onHoverOut={onHoverOut}
        />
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
  /** Every descendant in post-order; pin, unpin, and archive cascade to them. Leaves pass `NO_DESCENDANTS`. */
  descendants?: readonly CascadeTarget[];
}

/** Width of the "+N" count shown beside the archive confirm button. */
function cascadeCountWidth(text: string): number {
  return Math.max(16, text.length * 7 + 4);
}

/** Grace period before a hover-out hides row actions, so moving onto a sibling button never flickers. */
const HOVER_LEAVE_MS = 120;

/**
 * Hover shared by several sibling pressables (the row body, its action buttons, its pills).
 * Leaving one schedules a hide; entering any other cancels it.
 */
function useSharedHover() {
  const [hovered, setHovered] = useState(false);
  // Child relays send their final hover-out after this hook's cleanup on row unmount; ignore them.
  const mounted = useRef(true);
  /** Cancels the pending hide, if any. */
  const cancelLeave = useRef<(() => void) | null>(null);
  const clear = useCallback(() => {
    cancelLeave.current?.();
    cancelLeave.current = null;
  }, []);
  const enter = useCallback(() => {
    if (!mounted.current) return;
    clear();
    setHovered(true);
  }, [clear]);
  const leave = useCallback(() => {
    if (!mounted.current) return;
    clear();
    const timer = setTimeout(() => {
      cancelLeave.current = null;
      setHovered(false);
    }, HOVER_LEAVE_MS);
    cancelLeave.current = () => clearTimeout(timer);
  }, [clear]);
  useEffect(() => {
    // Set on every setup so a Strict Mode effect replay does not leave the guard false.
    mounted.current = true;
    return () => {
      mounted.current = false;
      clear();
    };
  }, [clear]);
  return { hovered, enter, leave };
}

interface LineBox {
  readonly y: number;
  readonly height: number;
}

/** Tracks where one line of the row body sits, so overlay controls can line up with it. */
function useLineBox(initial: LineBox) {
  const [box, setBox] = useState<LineBox>(initial);
  const onLayout = useCallback((event: LayoutChangeEvent) => {
    const { y, height } = event.nativeEvent.layout;
    setBox((prev) => (prev.y === y && prev.height === height ? prev : { y, height }));
  }, []);
  return [box, onLayout] as const;
}

/**
 * A calm card row: an optional kicker (project, time), the title as the hero line, and a muted
 * meta line. Only active or urgent states get color; settled workspaces show no status dot.
 *
 * The row body is one pressable that opens the workspace. Its controls (disclosure chevron, pin
 * and archive buttons, agent pills) are siblings drawn over or below it, never nested inside it:
 * a pressable inside a pressable lets the outer responder swallow or reroute the inner press on
 * React Native Web.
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
  descendants = NO_DESCENDANTS,
}: WorkspaceRowProps) {
  const workspace = useWorkspace(workspaceRef, selectRow);
  const actions = useRowActions(workspaceRef, descendants);
  const hover = useSharedHover();
  const [touchActions, setTouchActions] = useState(false);
  const nested = (row?.indent ?? 0) > 0;
  const paddingVertical = nested ? metrics.childPaddingVertical : metrics.rootPaddingVertical;
  const lineDefault = { y: paddingVertical, height: metrics.titleLineHeight };
  const [kickerLine, onKickerLayout] = useLineBox(lineDefault);
  const [titleLine, onTitleLayout] = useLineBox(lineDefault);
  if (!workspace) return null;

  const inTree = context === "tree";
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
  const disclosure = inTree && hasChildren && row && onToggle ? row : null;
  const roleStrip = display.showAgentRoles !== "never";

  // Hover reveals actions on desktop; touch layouts show them on the open row or after a long press.
  const showActions =
    display.showRowActions && (actions.confirming || (compact ? active || touchActions : hover.hovered));

  const meta = { color: theme.colors.foregroundMuted, fontSize: metrics.metaSize, lineHeight: metrics.metaLineHeight };
  const titleSize = nested ? metrics.childTitleSize : metrics.rootTitleSize;
  const hoverProps = { onHoverIn: hover.enter, onHoverOut: hover.leave };

  const descendantCount = descendants.length;
  // Only descendants not already in the target state are pinned or unpinned.
  const pinChanges = descendants.reduce((count, target) => (target.pinned === pinned ? count + 1 : count), 0);
  const confirmCount = actions.confirming && descendantCount > 0 ? `+${descendantCount}` : null;
  // Room for the two buttons plus the confirm count, so the overlay never covers the title.
  const actionWidth = 2 * metrics.touchTarget + (confirmCount ? cascadeCountWidth(confirmCount) : 0);

  const actionButtons = actions.confirming ? (
    <>
      {confirmCount ? (
        // Decorative: the confirm button's label already names the count. Hover falls through to the row.
        <View
          pointerEvents="none"
          accessible={false}
          importantForAccessibility="no-hide-descendants"
          style={{ width: cascadeCountWidth(confirmCount), alignItems: "flex-end", justifyContent: "center" }}
        >
          <Text
            numberOfLines={1}
            style={{
              color: theme.colors.statusDanger,
              fontSize: 10.5,
              lineHeight: metrics.metaLineHeight,
              fontWeight: "600",
              fontVariant: ["tabular-nums"],
            }}
          >
            {confirmCount}
          </Text>
        </View>
      ) : null}
      <IconButton
        theme={theme}
        metrics={metrics}
        icon="Check"
        label={`Confirm ${cascadeActionLabel("archive", descendantCount)}`}
        color={theme.colors.statusDanger}
        onPress={() => void actions.archive()}
        disabled={archiving}
        size={13}
        {...hoverProps}
      />
      <IconButton
        theme={theme}
        metrics={metrics}
        icon="X"
        label="Cancel archive"
        onPress={actions.cancelConfirm}
        size={13}
        {...hoverProps}
      />
    </>
  ) : (
    <>
      <IconButton
        theme={theme}
        metrics={metrics}
        icon={pinned ? "PinOff" : "Pin"}
        label={cascadeActionLabel(pinned ? "Unpin" : "Pin", pinChanges)}
        onPress={() => void actions.setPinned(!pinned)}
        disabled={actions.pinPending || archiving}
        size={13}
        {...hoverProps}
      />
      <IconButton
        theme={theme}
        metrics={metrics}
        icon="Archive"
        label={cascadeActionLabel("Archive", descendantCount)}
        onPress={actions.startConfirm}
        disabled={archiving}
        size={13}
        {...hoverProps}
      />
    </>
  );

  /**
   * Time, or a spacer the width of the two action buttons drawn over it. Sits on the kicker when
   * there is one, else on the title line.
   */
  const trailing = showActions ? (
    // Compact buttons (40pt) are taller than a text line; reserve their height so they never spill
    // onto the next line. Desktop buttons (22px) fit within the line plus its gap, so the row stays still.
    <View style={{ width: actionWidth, height: compact ? metrics.touchTarget : undefined }} />
  ) : time ? (
    <Text style={meta}>{time}</Text>
  ) : null;
  const actionLine = kicker ? kickerLine : titleLine;
  // At least one touch target tall, centered on the line, so the buttons are never clipped.
  const actionHeight = Math.max(actionLine.height, metrics.touchTarget);
  const actionTop = actionLine.y - (actionHeight - actionLine.height) / 2;

  const pill = row?.collapsed ? (
    <CollapsedPill theme={theme} count={row.descendantCount} rollup={row.rollup} containsActive={row.containsActive} />
  ) : null;

  return (
    <View style={{ flexDirection: "row", marginHorizontal: 6 }}>
      <IndentGuides theme={theme} count={row?.indent ?? 0} step={metrics.indentStep} />
      <View
        style={{
          flex: 1,
          minWidth: 0,
          minHeight: nested ? metrics.childCardMinHeight : metrics.rootCardMinHeight,
          marginVertical: nested ? metrics.childMarginVertical : metrics.rootMarginVertical,
          borderRadius: 8,
          // Context rows (ancestors kept for a quick filter) recede; the open row never does.
          opacity: archiving ? 0.65 : row?.contextOnly && !active ? 0.55 : 1,
          backgroundColor: active ? theme.colors.surface2 : hover.hovered ? theme.colors.surface1 : "transparent",
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${workspace.title}, ${archiving ? "Archiving" : statusText}${pinned ? ", pinned" : ""}`}
          accessibilityState={{ selected: active }}
          onPress={() => onOpen(workspaceRef)}
          onLongPress={compact && display.showRowActions ? () => setTouchActions((value) => !value) : undefined}
          {...hoverProps}
          style={({ pressed }) => ({
            flexGrow: 1,
            justifyContent: "center",
            paddingVertical,
            paddingHorizontal: metrics.rowPaddingHorizontal,
            borderRadius: 8,
            backgroundColor: pressed && !active ? theme.colors.surface2 : "transparent",
          })}
        >
          {kicker ? (
            <View
              onLayout={onKickerLayout}
              style={{ flexDirection: "row", alignItems: "center", gap: 6, marginBottom: metrics.lineGap }}
            >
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

          <View onLayout={onTitleLayout} style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
            {inTree ? (
              // The disclosure chevron is drawn over this slot as a sibling of the row body.
              <View style={{ width: metrics.disclosureWidth, alignItems: "center", justifyContent: "center" }}>
                {!disclosure && dotIndicator ? <StatusDot theme={theme} indicator={dotIndicator} /> : null}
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
        </Pressable>

        {roleStrip ? (
          <WorkspaceRoleStrip
            theme={theme}
            metrics={metrics}
            workspaceKey={workspaceRef.key}
            mode={display.showAgentRoles}
            indent={inTree ? metrics.disclosureWidth + 6 : 0}
            paddingBottom={paddingVertical}
            onOpenAgent={onOpenAgent}
            {...hoverProps}
          />
        ) : null}

        {disclosure && onToggle ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={disclosure.collapsed ? `Expand ${workspace.title}` : `Collapse ${workspace.title}`}
            accessibilityState={{ expanded: !disclosure.collapsed }}
            hitSlop={metrics.hitSlop}
            onPress={(event) => {
              event?.stopPropagation?.();
              onToggle(disclosure.workspaceKey);
            }}
            {...hoverProps}
            style={{
              position: "absolute",
              left: metrics.rowPaddingHorizontal,
              top: titleLine.y,
              height: titleLine.height,
              width: metrics.disclosureWidth,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Icon
              name={disclosure.collapsed ? "ChevronRight" : "ChevronDown"}
              size={metrics.iconSize}
              color={theme.colors.foregroundMuted}
            />
          </Pressable>
        ) : null}

        {showActions ? (
          <View
            style={{
              position: "absolute",
              right: metrics.rowPaddingHorizontal,
              top: actionTop,
              height: actionHeight,
              flexDirection: "row",
              alignItems: "center",
            }}
          >
            {actionButtons}
          </View>
        ) : null}
      </View>
    </View>
  );
});
