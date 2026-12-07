import { useRpc, useSettings, type PluginNewWorkspaceItemProps } from "@getpaseo/plugin/client";
import { Combobox, type ComboboxItem } from "@getpaseo/plugin/client/ui";
import { useCallback, useState } from "react";
import { searchGhqReposRpc, type GhqRepo } from "../shared/contracts";
import { repoDisplayName } from "../shared/search";
import { ghqSettings } from "../shared/settings";
import { useRepoActions } from "./repo-actions";

const SEARCH_LIMIT = 40;

interface RepoItem extends ComboboxItem {
  repo: GhqRepo;
}

type SelectedItem = ComboboxItem | null;

export function describeRepo(repo: GhqRepo): string {
  const location = [repo.owner, repo.host].filter(Boolean).join(" · ") || repo.relativePath;
  return `${location}${repo.registered ? " (Registered)" : ""}`;
}

/**
 * The GHQ field on the New workspace screen. The screen's Project picker is read-only to plugins,
 * so picking a repository registers it as a project (it then appears in the picker) or, when
 * configured, creates the workspace directly.
 */
export function NewWorkspaceGhq(_props: PluginNewWorkspaceItemProps) {
  const settings = useSettings(ghqSettings);
  const search = useRpc(searchGhqReposRpc);
  const actions = useRepoActions();
  const [selected, setSelected] = useState(null as SelectedItem);

  // Never act on defaults: while settings load, fail, or are invalid, the field is hidden, so it
  // cannot appear when the user hid it or run an action the user did not choose.
  const values = settings.status === "ready" ? settings.values : null;
  const action = values?.newWorkspaceAction ?? null;
  const isolation = values?.defaultIsolation ?? null;

  const runSearch = useCallback(
    async ({ query }: { query: string }) => {
      const result = await search({ query, limit: SEARCH_LIMIT });
      // Surface a real failure (such as ghq missing) through the Combobox error state.
      if (result.error && result.repos.length === 0) throw new Error(result.error);
      return result.repos.map(
        (repo): RepoItem => ({
          id: repo.fullPath,
          label: repo.name,
          description: describeRepo(repo),
          repo,
        }),
      );
    },
    [search],
  );

  const onSelect = useCallback(
    async ({ item }: { item: RepoItem }) => {
      if (action === null || isolation === null) return;
      const repo = item.repo;
      setSelected({ id: item.id, label: repoDisplayName(repo), description: item.description });
      if (action === "create-workspace") {
        await actions.createWorkspace(repo, isolation);
        return;
      }
      await actions.register(repo, { pickerHint: true });
    },
    [actions, action, isolation],
  );

  if (values === null || !values.showNewWorkspaceItem) return null;

  return (
    <Combobox
      title="GHQ"
      icon="FolderGit2"
      value={selected}
      search={runSearch}
      onSelect={onSelect}
    />
  );
}
