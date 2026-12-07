import type { PluginWorkspaceSnapshot } from "@getpaseo/plugin";
import {
  useHosts,
  useProjects,
  useWorkspaces,
  type AgentRef,
  type PluginSidebarViewProps,
  type ProjectRef,
  type WorkspaceRef,
} from "@getpaseo/plugin/client";
import { Icon, ScrollView, TextInput } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Text, View } from "react-native";
import {
  buildDescendantIndex,
  buildTree,
  compareWorkspaces,
  countQuickFilters,
  hostIdOfKey,
  matchesSearch,
  normalizeSearch,
  pruneKeys,
  shouldShowHost,
  toggleKey,
  withKeys,
  type QuickFilter,
  type StructureEntry,
} from "../shared/tree-model";
import { EmptyText, IconButton } from "./parts";
import { OlderToggle } from "./older-row";
import { ProjectHeader } from "./project-header";
import { QuickFilterBar } from "./quick-filters";
import { useTreeStructure } from "./structure";
import { rowMetrics } from "./theme";
import { useTreeSettings } from "./use-tree-settings";
import { NO_DESCENDANTS, WorkspaceRowView, type CascadeTarget, type RowDisplay } from "./workspace-row";

const PROJECT_QUERY = {
  groupBy: (project: { ref: ProjectRef; displayName: string }) => ({
    key: project.ref.key,
    title: project.displayName,
  }),
};

const TICK_MS = 60_000;
/** Activity windows (Active, Older) are hours or days wide; a coarse clock keeps the tree still. */
const MODEL_TICK_MS = 5 * 60_000;

/** Ticker for relative times (every minute) and activity windows (coarser). */
function useNow(enabled: boolean, interval: number = TICK_MS): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), interval);
    return () => clearInterval(timer);
  }, [enabled, interval]);
  return now;
}

export function WorkspaceTreeView({ theme, layout, active, navigation }: PluginSidebarViewProps) {
  const metrics = useMemo(() => rowMetrics(layout.compact), [layout.compact]);
  const settings = useTreeSettings();
  const { values, update } = settings;
  const structure = useTreeStructure({ sortOrder: values.sortOrder });
  const projectGroups = useProjects(PROJECT_QUERY);
  const hosts = useHosts();
  const [search, setSearch] = useState("");
  const tokens = useMemo(() => normalizeSearch(search), [search]);
  const searching = tokens.length > 0;
  const activeKey = active.workspace?.key ?? null;

  const projectRefs = useMemo(() => {
    const refs = new Map<string, ProjectRef>();
    for (const group of projectGroups) if (group.items[0]) refs.set(group.key, group.items[0]);
    return refs;
  }, [projectGroups]);

  const extraProjects = useMemo(
    () =>
      values.showEmptyProjects
        ? projectGroups.map((group) => ({ key: group.key, title: group.title ?? group.key }))
        : [],
    [values.showEmptyProjects, projectGroups],
  );

  const quickFilter = values.quickFilter;
  const modelNow = useNow(true, MODEL_TICK_MS);
  const tree = useMemo(
    () =>
      buildTree(structure.entries, {
        collapsedProjectKeys: values.collapsedProjectKeys,
        collapsedWorkspaceKeys: values.collapsedWorkspaceKeys,
        activeKey,
        showBackground: values.showBackgroundWorkspaces,
        sortOrder: values.sortOrder,
        projectTitles: structure.projectTitles,
        extraProjects,
        quickFilter,
        searching,
        now: modelNow,
        collapseOlderAfterDays: values.collapseOlderAfterDays,
        expandedOlderProjectKeys: values.expandedOlderProjectKeys,
      }),
    [structure, values, activeKey, extraProjects, quickFilter, searching, modelNow],
  );
  const filterCounts = useMemo(
    () =>
      countQuickFilters(structure.entries, {
        activeKey,
        now: modelNow,
        showBackground: values.showBackgroundWorkspaces,
      }),
    [structure, activeKey, modelNow, values.showBackgroundWorkspaces],
  );
  const setQuickFilter = useCallback(
    (filter: QuickFilter) => update((current) => ({ ...current, quickFilter: filter })),
    [update],
  );

  const entryByKey = useMemo(() => {
    const map = new Map<string, StructureEntry>();
    for (const entry of structure.entries) map.set(entry.key, entry);
    return map;
  }, [structure]);

  // Descendant targets per workspace for cascading row actions. Lists equal to the previous ones are
  // reused, so a structure change elsewhere does not re-render every parent row.
  const previousDescendants = useRef<ReadonlyMap<string, readonly CascadeTarget[]>>(new Map());
  const descendantsByKey = useMemo(() => {
    const next = new Map<string, readonly CascadeTarget[]>();
    for (const [key, entries] of buildDescendantIndex(structure.entries, values.showBackgroundWorkspaces)) {
      const targets: CascadeTarget[] = [];
      for (const entry of entries) {
        const ref = structure.refs.get(entry.key);
        if (ref) targets.push({ ref, pinned: entry.pinned });
      }
      if (targets.length === 0) continue;
      const previous = previousDescendants.current.get(key);
      const same =
        previous !== undefined &&
        previous.length === targets.length &&
        previous.every((target, index) => target.ref === targets[index]!.ref && target.pinned === targets[index]!.pinned);
      next.set(key, same ? previous : targets);
    }
    return next;
  }, [structure, values.showBackgroundWorkspaces]);
  useEffect(() => {
    previousDescendants.current = descendantsByKey;
  }, [descendantsByKey]);
  const descendantsOf = (key: string) => descendantsByKey.get(key) ?? NO_DESCENDANTS;

  const searchQuery = useMemo(
    () => ({
      where: (workspace: PluginWorkspaceSnapshot) =>
        searching &&
        (values.showBackgroundWorkspaces || !workspace.background) &&
        matchesSearch(workspace, tokens),
      orderBy: compareWorkspaces(values.sortOrder),
    }),
    [searching, tokens, values.showBackgroundWorkspaces, values.sortOrder],
  );
  const searchResults = useWorkspaces(searchQuery);

  const hostLabels = useMemo(
    () =>
      shouldShowHost(values.showHost, hosts.length)
        ? new Map(hosts.map((host) => [host.serverId, host.label]))
        : null,
    [values.showHost, hosts],
  );
  const now = useNow(values.showRelativeTime);
  const display = useMemo<RowDisplay>(
    () => ({
      showBranch: values.showBranch,
      showDiffStat: values.showDiffStat,
      showRelativeTime: values.showRelativeTime,
      showStatusLabel: values.showStatusLabel,
      showLabels: values.showLabels,
      showWorkspaceKind: values.showWorkspaceKind,
      showRowActions: values.showRowActions,
      showAgentRoles: values.showAgentRoles,
      hostLabels,
    }),
    [
      values.showBranch,
      values.showDiffStat,
      values.showRelativeTime,
      values.showStatusLabel,
      values.showLabels,
      values.showWorkspaceKind,
      values.showRowActions,
      values.showAgentRoles,
      hostLabels,
    ],
  );
  const openAgent = useCallback((ref: AgentRef) => navigation.openAgent(ref), [navigation]);
  const rowBase = { theme, metrics, compact: layout.compact, display, now, onOpenAgent: openAgent };

  const liveWorkspaceKeys = useMemo(() => new Set(structure.refs.keys()), [structure]);
  const liveProjectKeys = useMemo(
    () => new Set([...structure.projectTitles.keys(), ...projectGroups.map((group) => group.key)]),
    [structure, projectGroups],
  );
  // Only online hosts can tell us an entity is gone; keys of other hosts stay untouched.
  const onlineHostIds = useMemo(
    () => new Set(hosts.filter((host) => host.status === "online").map((host) => host.serverId)),
    [hosts],
  );

  const toggleWorkspace = useCallback(
    (key: string) =>
      update((current) => ({
        ...current,
        collapsedWorkspaceKeys: toggleKey(
          pruneKeys(current.collapsedWorkspaceKeys, liveWorkspaceKeys, onlineHostIds),
          key,
        ),
      })),
    [update, liveWorkspaceKeys, onlineHostIds],
  );
  const toggleProject = useCallback(
    (key: string) =>
      update((current) => ({
        ...current,
        collapsedProjectKeys: toggleKey(pruneKeys(current.collapsedProjectKeys, liveProjectKeys, onlineHostIds), key),
      })),
    [update, liveProjectKeys, onlineHostIds],
  );
  const toggleOlder = useCallback(
    (key: string) =>
      update((current) => ({
        ...current,
        expandedOlderProjectKeys: toggleKey(
          pruneKeys(current.expandedOlderProjectKeys, liveProjectKeys, onlineHostIds),
          key,
        ),
      })),
    [update, liveProjectKeys, onlineHostIds],
  );
  const olderProjectKeys = useMemo(() => Array.from(tree.olderRoots.keys()), [tree.olderRoots]);
  const expandAll = useCallback(
    () =>
      update((current) => ({
        ...current,
        collapsedProjectKeys: [],
        collapsedWorkspaceKeys: [],
        expandedOlderProjectKeys: withKeys(
          pruneKeys(current.expandedOlderProjectKeys, liveProjectKeys, onlineHostIds),
          olderProjectKeys,
        ),
      })),
    [update, liveProjectKeys, onlineHostIds, olderProjectKeys],
  );
  const collapseAll = useCallback(
    () =>
      update((current) => ({
        ...current,
        collapsedWorkspaceKeys: withKeys(
          pruneKeys(current.collapsedWorkspaceKeys, liveWorkspaceKeys, onlineHostIds),
          tree.parentKeys,
        ),
        expandedOlderProjectKeys: [],
      })),
    [update, liveWorkspaceKeys, onlineHostIds, tree.parentKeys],
  );

  const openWorkspace = useCallback((ref: WorkspaceRef) => navigation.openWorkspace(ref), [navigation]);
  const openProject = useCallback((ref: ProjectRef) => navigation.openProject(ref), [navigation]);

  const sectionLabel = (label: string, icon: string) => (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        paddingHorizontal: metrics.paddingHorizontal,
        minHeight: metrics.minHeight - 4,
        marginTop: 4,
      }}
    >
      <Icon name={icon} size={metrics.iconSize - 2} color={theme.colors.foregroundMuted} />
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: metrics.secondarySize, fontWeight: "600" }}>
        {label}
      </Text>
    </View>
  );

  const renderBody = () => {
    if (searching) {
      if (searchResults.length === 0) {
        return <EmptyText theme={theme} metrics={metrics} text={`No workspaces match “${search.trim()}”`} />;
      }
      return (
        <>
          {sectionLabel(`${searchResults.length} match${searchResults.length === 1 ? "" : "es"}`, "Search")}
          {searchResults.map((ref) => {
            const parentKey = entryByKey.get(ref.key)?.parentKey ?? null;
            const parent = parentKey === null ? undefined : (structure.refs.get(parentKey) ?? null);
            return (
              <WorkspaceRowView
                key={ref.key}
                {...rowBase}
                workspaceRef={ref}
                active={ref.key === activeKey}
                onOpen={openWorkspace}
                context="search"
                parent={parent}
                descendants={descendantsOf(ref.key)}
              />
            );
          })}
        </>
      );
    }

    if (tree.rows.length === 0) {
      return (
        <EmptyText
          theme={theme}
          metrics={metrics}
          text={quickFilter === "all" ? "No workspaces yet" : "No workspaces match this filter"}
        />
      );
    }

    return (
      <>
        {tree.pinned.length > 0 ? (
          <>
            {sectionLabel("Pinned", "Pin")}
            {tree.pinned.map((key) => {
              const ref = structure.refs.get(key);
              if (!ref) return null;
              return (
                <WorkspaceRowView
                  key={`pin:${key}`}
                  {...rowBase}
                  workspaceRef={ref}
                  active={key === activeKey}
                  onOpen={openWorkspace}
                  context="pinned"
                  descendants={descendantsOf(key)}
                />
              );
            })}
          </>
        ) : null}
        {tree.rows.map((row, index) => {
          if (row.kind === "project") {
            const hostId = hostIdOfKey(row.projectKey);
            const hostLabel = hostId !== null && hostLabels ? (hostLabels.get(hostId) ?? null) : null;
            return (
              <ProjectHeader
                key={row.id}
                theme={theme}
                metrics={metrics}
                row={row}
                projectRef={projectRefs.get(row.projectKey) ?? null}
                hostLabel={hostLabel}
                first={index === 0 && tree.pinned.length === 0}
                onToggle={toggleProject}
                onOpenProject={openProject}
              />
            );
          }
          if (row.kind === "older") {
            return <OlderToggle key={row.id} theme={theme} metrics={metrics} row={row} onToggle={toggleOlder} />;
          }
          const ref = structure.refs.get(row.workspaceKey);
          if (!ref) return null;
          return (
            <WorkspaceRowView
              key={row.id}
              {...rowBase}
              workspaceRef={ref}
              active={row.workspaceKey === activeKey}
              onOpen={openWorkspace}
              row={row}
              onToggle={toggleWorkspace}
              descendants={descendantsOf(row.workspaceKey)}
            />
          );
        })}
      </>
    );
  };

  return (
    <View style={{ flex: 1, backgroundColor: theme.colors.surface0 }}>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 4,
          paddingHorizontal: 6,
          paddingVertical: 4,
          borderBottomWidth: 1,
          borderBottomColor: theme.colors.border,
        }}
      >
        <View
          style={{
            flex: 1,
            flexDirection: "row",
            alignItems: "center",
            gap: 7,
            minHeight: metrics.minHeight - 2,
            paddingHorizontal: 6,
          }}
        >
          <Icon name="Search" size={metrics.iconSize - 2} color={theme.colors.foregroundMuted} />
          <TextInput
            value={search}
            onChangeText={setSearch}
            placeholder="Filter workspaces"
            placeholderTextColor={theme.colors.foregroundMuted}
            accessibilityLabel="Filter workspaces"
            autoCorrect={false}
            autoCapitalize="none"
            style={{
              flex: 1,
              minWidth: 0,
              color: theme.colors.foreground,
              fontSize: metrics.rootTitleSize - 0.5,
              paddingVertical: 4,
              backgroundColor: "transparent",
              borderWidth: 0,
            }}
          />
          {search ? (
            <IconButton theme={theme} metrics={metrics} icon="X" label="Clear filter" onPress={() => setSearch("")} size={12} />
          ) : null}
        </View>
        <IconButton theme={theme} metrics={metrics} icon="ChevronsUpDown" label="Expand all" onPress={expandAll} />
        <IconButton theme={theme} metrics={metrics} icon="ChevronsDownUp" label="Collapse all" onPress={collapseAll} />
      </View>
      {searching ? null : (
        <View style={{ paddingTop: 6, borderBottomWidth: 1, borderBottomColor: theme.colors.border }}>
          <QuickFilterBar
            theme={theme}
            metrics={metrics}
            compact={layout.compact}
            value={quickFilter}
            counts={filterCounts}
            onChange={setQuickFilter}
          />
        </View>
      )}
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingBottom: 12 }}>
        {renderBody()}
      </ScrollView>
    </View>
  );
}

