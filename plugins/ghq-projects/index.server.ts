import type { PluginServerContext } from "@getpaseo/plugin/server";
import { createGhqService, errorText } from "./server/ghq";
import { registerProject } from "./server/paseo-cli";
import { createSystemDeps } from "./server/system";
import { listGhqReposRpc, registerGhqProjectRpc, searchGhqReposRpc } from "./shared/contracts";
import { DEFAULT_GHQ_SETTINGS, ghqSettings } from "./shared/settings";

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(ghqSettings);
  const deps = createSystemDeps();
  const service = createGhqService(deps);

  async function readGhqPath(): Promise<string> {
    try {
      const state = await settings.read();
      return state.status === "ready" ? state.values.ghqPath : DEFAULT_GHQ_SETTINGS.ghqPath;
    } catch (error) {
      console.warn("[ghq-projects] Reading settings failed", errorText(error));
      return DEFAULT_GHQ_SETTINGS.ghqPath;
    }
  }

  // A changed ghq path must not serve repositories found with the previous binary.
  const unsubscribe = settings.subscribe(() => service.invalidateAll());

  server.handle(listGhqReposRpc, async (input, { paseo }) => {
    try {
      return await service.listRepos(paseo, {
        ghqPath: await readGhqPath(),
        forceRefresh: input.forceRefresh,
        refreshIndex: input.refreshIndex,
      });
    } catch (error) {
      console.error("[ghq-projects] Listing repositories failed", error);
      return { ok: false, roots: [], ghqBinary: null, repos: [], error: errorText(error) };
    }
  });

  server.handle(searchGhqReposRpc, async (input, { paseo }) => {
    try {
      return await service.searchRepos(paseo, { ghqPath: await readGhqPath(), query: input.query, limit: input.limit });
    } catch (error) {
      console.error("[ghq-projects] Searching repositories failed", error);
      return { repos: [], error: errorText(error) };
    }
  });

  server.handle(registerGhqProjectRpc, async (input, { paseo }) => {
    const result = await registerProject(input.path, paseo, deps);
    if (result.ok) service.invalidatePaseoIndex();
    else console.warn("[ghq-projects] Registering a project failed", result.error);
    return result;
  });

  // Workspace counts come from the cached Paseo index; drop it whenever workspaces change.
  // Notification hooks: Paseo does not wait on them, and they must never throw.
  const removeHooks = [
    server.addHook("workspace.create.after", async () => {
      service.invalidatePaseoIndex();
    }),
    server.addHook("workspace.archive.after", async () => {
      service.invalidatePaseoIndex();
    }),
  ];

  return () => {
    for (const remove of removeHooks.reverse()) {
      try {
        remove();
      } catch (error) {
        console.warn("[ghq-projects] cleanup failed", error);
      }
    }
    unsubscribe();
  };
}
