import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc, type PluginScreenProps } from "@getpaseo/plugin/client";
import { FlatList, Icon, Loading, TextInput } from "@getpaseo/plugin/client/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { memo, useCallback, useDeferredValue, useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import { listGhqReposRpc, type GhqRepo } from "../shared/contracts";
import { filterAndRankRepos } from "../shared/search";
import { ActionButton, Badge, FilterChip, tint } from "./components";
import { errorMessage, REPOS_QUERY_KEY, useRepoActions, type Isolation } from "./repo-actions";

type Filter = "all" | "unregistered" | "registered";
type RowAction = Isolation | "register";
/** The row and action that is running, keyed by repository path. */
type BusyState = Record<string, RowAction>;
type Flag = boolean;

const FILTERS: readonly { id: Filter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "unregistered", label: "Unregistered" },
  { id: "registered", label: "Registered" },
];

export interface GhqScreenOptions {
  openSettings(): void;
}

/** Builds the screen once per plugin load, so it can open the plugin's settings tab. */
export function createGhqScreen(options: GhqScreenOptions) {
  function GhqScreenWithSettings(props: PluginScreenProps) {
    return <GhqScreen {...props} openSettings={options.openSettings} />;
  }
  GhqScreenWithSettings.displayName = "GhqProjectsScreen";
  return GhqScreenWithSettings;
}

export function GhqScreen({
  theme,
  layout,
  host,
  navigation,
  openSettings,
}: PluginScreenProps & { openSettings?: () => void }) {
  const colors = theme.colors;
  const compact = layout.compact;
  const listRepos = useRpc(listGhqReposRpc);
  const queryClient = useQueryClient();
  const actions = useRepoActions();

  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all" as Filter);
  const [busy, setBusy] = useState({} as BusyState);
  const [refreshing, setRefreshing] = useState(false);
  const deferredQuery = useDeferredValue(query);

  const queryKey = useMemo(() => [...REPOS_QUERY_KEY, host.id], [host.id]);
  const list = useQuery({
    queryKey,
    queryFn: () => listRepos({}),
    staleTime: 10_000,
  });

  const refresh = useCallback(async () => {
    setRefreshing(true);
    try {
      const fresh = await listRepos({ forceRefresh: true });
      queryClient.setQueryData(queryKey, fresh);
    } catch (error) {
      queryClient.setQueryData(queryKey, {
        ok: false,
        roots: [],
        ghqBinary: null,
        repos: [],
        error: errorMessage(error),
      });
    } finally {
      setRefreshing(false);
    }
  }, [listRepos, queryClient, queryKey]);

  const repos = list.data?.repos ?? [];
  const counts = useMemo(() => {
    let registered = 0;
    for (const repo of repos) if (repo.registered) registered += 1;
    return { all: repos.length, registered, unregistered: repos.length - registered };
  }, [repos]);

  const visible = useMemo(() => {
    const scoped =
      filter === "registered"
        ? repos.filter((repo) => repo.registered)
        : filter === "unregistered"
          ? repos.filter((repo) => !repo.registered)
          : repos;
    return filterAndRankRepos(scoped, deferredQuery);
  }, [repos, filter, deferredQuery]);

  const run = useCallback(
    async (repo: GhqRepo, action: RowAction) => {
      setBusy((current) => ({ ...current, [repo.fullPath]: action }));
      try {
        if (action === "register") {
          await actions.register(repo);
        } else {
          const workspaceId = await actions.createWorkspace(repo, action);
          if (workspaceId) navigation?.openWorkspace({ workspaceId });
        }
      } finally {
        setBusy((current) => {
          const next = { ...current };
          delete next[repo.fullPath];
          return next;
        });
      }
    },
    [actions, navigation],
  );

  const styles = useMemo(
    () => ({
      root: { flex: 1, backgroundColor: colors.surface0 },
      header: {
        paddingHorizontal: compact ? 12 : 24,
        paddingTop: compact ? 12 : 20,
        paddingBottom: 12,
        gap: 12,
        borderBottomWidth: 1,
        borderBottomColor: colors.border,
      },
      searchBox: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 8,
        paddingHorizontal: 10,
        minHeight: 38,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.surface1,
      },
      searchInput: { flex: 1, color: colors.foreground, fontSize: 14, paddingVertical: 8 },
      muted: { color: colors.foregroundMuted, fontSize: 12 },
    }),
    [colors, compact],
  );

  const renderItem = useCallback(
    ({ item }: { item: GhqRepo }) => (
      <RepoRow repo={item} theme={theme} compact={compact} busy={busy[item.fullPath] ?? null} onAction={run} />
    ),
    [theme, compact, busy, run],
  );

  if (list.isPending) {
    return (
      <View style={styles.root}>
        <Loading />
      </View>
    );
  }

  const data = list.data;
  const failure = list.isError ? errorMessage(list.error) : data && !data.ok ? (data.error ?? "ghq failed") : null;

  return (
    <View style={styles.root}>
      <View style={styles.header}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <View style={[styles.searchBox, { flex: 1 }]}>
            <Icon name="Search" size={16} color={colors.foregroundMuted} />
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder="Search repositories (name, owner/name, host...)"
              placeholderTextColor={colors.foregroundMuted}
              autoCapitalize="none"
              autoCorrect={false}
              spellCheck={false}
              autoFocus={!compact}
              accessibilityLabel="Search ghq repositories"
              style={styles.searchInput}
            />
            {query ? (
              <Pressable accessibilityRole="button" accessibilityLabel="Clear search" hitSlop={8} onPress={() => setQuery("")}>
                <Icon name="X" size={16} color={colors.foregroundMuted} />
              </Pressable>
            ) : null}
          </View>
          <ActionButton
            label={compact ? "" : "Refresh"}
            accessibilityLabel="Rescan ghq repositories"
            icon="RefreshCw"
            theme={theme}
            busy={refreshing}
            onPress={() => void refresh()}
          />
        </View>
        <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          {FILTERS.map((entry) => (
            <FilterChip
              key={entry.id}
              label={entry.label}
              count={counts[entry.id]}
              active={filter === entry.id}
              theme={theme}
              onPress={() => setFilter(entry.id)}
            />
          ))}
          {!failure ? (
            <Text style={[styles.muted, { marginLeft: compact ? 0 : "auto" }]}>
              {deferredQuery.trim() || filter !== "all"
                ? `${visible.length} of ${counts.all} repositories`
                : `${counts.all} repositories`}
            </Text>
          ) : null}
        </View>
        {data?.ok && data.error ? (
          <Text style={[styles.muted, { color: colors.statusWarning }]}>{data.error}</Text>
        ) : null}
      </View>

      {failure ? (
        <ErrorState
          theme={theme}
          compact={compact}
          message={failure}
          ghqBinary={data?.ghqBinary ?? null}
          retrying={refreshing}
          onRetry={() => void refresh()}
          onOpenSettings={openSettings}
        />
      ) : (
        <FlatList
          data={visible}
          keyExtractor={(repo) => repo.fullPath}
          renderItem={renderItem}
          keyboardShouldPersistTaps="handled"
          initialNumToRender={30}
          contentContainerStyle={{ paddingHorizontal: compact ? 8 : 16, paddingVertical: 8 }}
          ListEmptyComponent={
            <View style={{ padding: 32, alignItems: "center", gap: 8 }}>
              <Icon name="FolderSearch" size={28} color={colors.foregroundMuted} />
              <Text style={{ color: colors.foregroundMuted, fontSize: 13, textAlign: "center" }}>
                {counts.all === 0
                  ? "ghq has no repositories yet. Clone one with ghq get, then press Refresh."
                  : "No repositories match this search."}
              </Text>
            </View>
          }
        />
      )}
    </View>
  );
}

const RepoRow = memo(function RepoRow({
  repo,
  theme,
  compact,
  busy,
  onAction,
}: {
  repo: GhqRepo;
  theme: PluginTheme;
  compact: Flag;
  busy: RowAction | null;
  onAction(repo: GhqRepo, action: RowAction): void;
}) {
  const colors = theme.colors;
  const location = [repo.owner, repo.host].filter(Boolean).join(" · ");
  const buttons = (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6, justifyContent: compact ? "flex-start" : "flex-end" }}>
      <ActionButton
        label="Worktree"
        icon="GitBranchPlus"
        variant="primary"
        compact
        theme={theme}
        busy={busy === "worktree"}
        disabled={busy !== null && busy !== "worktree"}
        accessibilityLabel={`Create a worktree workspace for ${repo.relativePath}`}
        onPress={() => onAction(repo, "worktree")}
      />
      <ActionButton
        label="Local"
        icon="Folder"
        compact
        theme={theme}
        busy={busy === "local"}
        disabled={busy !== null && busy !== "local"}
        accessibilityLabel={`Open ${repo.relativePath} as a local workspace`}
        onPress={() => onAction(repo, "local")}
      />
      {!repo.registered ? (
        <ActionButton
          label="Register"
          icon="FolderPlus"
          compact
          theme={theme}
          busy={busy === "register"}
          disabled={busy !== null && busy !== "register"}
          accessibilityLabel={`Register ${repo.relativePath} as a Paseo project`}
          onPress={() => onAction(repo, "register")}
        />
      ) : null}
    </View>
  );

  return (
    <View
      style={{
        flexDirection: compact ? "column" : "row",
        alignItems: compact ? "stretch" : "center",
        gap: compact ? 8 : 12,
        paddingHorizontal: 12,
        paddingVertical: 10,
        marginVertical: 2,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.surface1,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 10, flex: compact ? undefined : 1, minWidth: 0 }}>
        <View
          style={{
            width: 30,
            height: 30,
            borderRadius: 6,
            alignItems: "center",
            justifyContent: "center",
            backgroundColor: repo.registered ? (tint(colors.statusSuccess, 0.14) ?? colors.surface2) : colors.surface2,
          }}
        >
          <Icon name="FolderGit2" size={16} color={repo.registered ? colors.statusSuccess : colors.foregroundMuted} />
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
            <Text numberOfLines={1} style={{ color: colors.foreground, fontSize: 14, fontWeight: "600", flexShrink: 1 }}>
              {repo.name}
            </Text>
            {repo.registered ? <Badge label="Registered" tone="success" icon="Check" theme={theme} /> : null}
            {repo.workspaceCount > 0 ? (
              <Badge
                label={`${repo.workspaceCount} workspace${repo.workspaceCount === 1 ? "" : "s"}`}
                tone="accent"
                icon="LayoutGrid"
                theme={theme}
              />
            ) : null}
          </View>
          <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 12 }}>
            {location || repo.relativePath}
          </Text>
          {!compact ? (
            <Text numberOfLines={1} selectable style={{ color: colors.foregroundMuted, fontSize: 11, opacity: 0.8 }}>
              {repo.fullPath}
            </Text>
          ) : null}
        </View>
      </View>
      {buttons}
    </View>
  );
});

function ErrorState({
  theme,
  compact,
  message,
  ghqBinary,
  retrying,
  onRetry,
  onOpenSettings,
}: {
  theme: PluginTheme;
  compact: Flag;
  message: string;
  ghqBinary: string | null;
  retrying: Flag;
  onRetry(): void;
  onOpenSettings?: () => void;
}) {
  const colors = theme.colors;
  const notFound = ghqBinary === null;
  return (
    <View style={{ padding: compact ? 16 : 32, alignItems: "center" }}>
      <View
        style={{
          maxWidth: 520,
          width: "100%",
          gap: 12,
          padding: 20,
          borderRadius: 10,
          borderWidth: 1,
          borderColor: tint(colors.statusDanger, 0.4) ?? colors.border,
          backgroundColor: tint(colors.statusDanger, 0.08) ?? colors.surface1,
        }}
      >
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Icon name="TriangleAlert" size={18} color={colors.statusDanger} />
          <Text style={{ color: colors.foreground, fontSize: 15, fontWeight: "600", flex: 1 }}>
            {notFound ? "ghq was not found" : "Could not list ghq repositories"}
          </Text>
        </View>
        <Text selectable style={{ color: colors.foreground, fontSize: 13, lineHeight: 19 }}>
          {message}
        </Text>
        <Text style={{ color: colors.foregroundMuted, fontSize: 12, lineHeight: 18 }}>
          {notFound
            ? "Install ghq on this host, or set the full path to the ghq executable in Settings → Plugins → GHQ Projects → GHQ path."
            : ghqBinary
              ? `Using ${ghqBinary}. Check that ghq runs on this host, or set a different path in Settings.`
              : "Check the ghq path in Settings."}
        </Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          <ActionButton label="Try again" icon="RefreshCw" theme={theme} busy={retrying} onPress={onRetry} />
          {onOpenSettings ? (
            <ActionButton label="Open settings" icon="Settings" theme={theme} variant="primary" onPress={onOpenSettings} />
          ) : null}
        </View>
      </View>
    </View>
  );
}
