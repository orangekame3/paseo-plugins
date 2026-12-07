import type { RpcOutput } from "@getpaseo/plugin";
import { usePaseo, useRpc, type PluginPaseoApi } from "@getpaseo/plugin/client";
import { useToast } from "@getpaseo/plugin/client/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { listGhqReposRpc, registerGhqProjectRpc, type GhqRepo } from "../shared/contracts";
import { repoDisplayName } from "../shared/search";

export const GHQ_SCREEN_ID = "ghq-projects";
export const GHQ_SETTINGS_ID = "ghq";
/** Query key prefix of the repository list; the host's query cache scopes it. */
export const REPOS_QUERY_KEY = ["ghq-projects", "repos"] as const;

export type Isolation = "worktree" | "local";

type WorkspaceSource = Parameters<PluginPaseoApi["workspaces"]["create"]>[0]["source"];
type RegisterContract = typeof registerGhqProjectRpc;
type RegisterOutcome = RpcOutput<RegisterContract>;

/** A worktree cut from the repository, or the repository directory itself. */
export function workspaceSource(repo: Pick<GhqRepo, "fullPath" | "projectId">, isolation: Isolation): WorkspaceSource {
  const projectId = repo.projectId ? { projectId: repo.projectId } : {};
  return isolation === "worktree"
    ? { kind: "worktree", cwd: repo.fullPath, ...projectId }
    : { kind: "directory", path: repo.fullPath, ...projectId };
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  if (typeof error === "string" && error) return error;
  return "Something went wrong";
}

/** Workspace creation and project registration with toasts and list refreshes. */
export function useRepoActions() {
  const paseo = usePaseo();
  const toast = useToast();
  const queryClient = useQueryClient();
  const registerCall = useRpc(registerGhqProjectRpc);

  const listCall = useRpc(listGhqReposRpc);

  /**
   * Re-reads Paseo state on the server, then refetches the list. The server's workspace hooks do
   * not block `workspaces.create()`, so the explicit `refreshIndex` read is what guarantees fresh
   * workspace counts. Skipped when no repository list is on screen.
   */
  const refreshList = useCallback(async () => {
    if (queryClient.getQueriesData({ queryKey: REPOS_QUERY_KEY }).length === 0) return;
    try {
      await listCall({ refreshIndex: true });
    } catch {
      // The refetch below reports the error state.
    }
    await queryClient.invalidateQueries({ queryKey: REPOS_QUERY_KEY });
  }, [listCall, queryClient]);

  /** Creates a workspace and returns its id, or null after showing the error. */
  const createWorkspace = useCallback(
    async (repo: GhqRepo, isolation: Isolation) => {
      const label = repoDisplayName(repo);
      try {
        const workspace = await paseo.workspaces.create({ source: workspaceSource(repo, isolation) });
        toast.show(
          isolation === "worktree" ? `Created a worktree workspace for ${label}` : `Opened ${label} as a local workspace`,
          { variant: "success" },
        );
        void refreshList();
        return workspace.id;
      } catch (error) {
        toast.error(`Could not create a workspace for ${label}: ${errorMessage(error)}`);
        return null;
      }
    },
    [paseo, toast, refreshList],
  );

  /** Registers the repository as a project and returns the RPC result, or null when the call failed. */
  const register = useCallback(
    async (repo: GhqRepo, options: { pickerHint?: boolean } = {}) => {
      const label = repoDisplayName(repo);
      let result: RegisterOutcome;
      try {
        result = await registerCall({ path: repo.fullPath });
      } catch (error) {
        toast.error(`Could not register ${label}: ${errorMessage(error)}`);
        return null;
      }
      if (!result.ok) {
        toast.error(`Could not register ${label}: ${result.error ?? "unknown error"}`);
        return result;
      }
      if (result.alreadyRegistered) {
        toast.show(
          options.pickerHint ? `${label} is already registered — select it in the Project picker` : `${label} is already registered`,
          { variant: "info" },
        );
      } else {
        toast.show(
          options.pickerHint ? `Registered ${label} — select it in the Project picker` : `Registered ${label} as a Paseo project`,
          { variant: "success" },
        );
      }
      void refreshList();
      return result;
    },
    [registerCall, toast, refreshList],
  );

  return { createWorkspace, register, refreshList };
}
