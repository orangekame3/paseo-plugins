// Finds ghq, lists its repositories, and enriches them with Paseo project and workspace state.
import type { GhqRepo } from "../shared/contracts";
import { DEFAULT_SEARCH_LIMIT, MAX_SEARCH_LIMIT } from "../shared/contracts";
import { filterAndRankRepos, parseGhqOutput, parseGhqRoots, type ParsedGhqRepo } from "../shared/search";
import {
  childEnv,
  describeExecError,
  expandHome,
  findExecutable,
  pathApi,
  type SystemDeps,
} from "./system";

/** Per-command cap for ghq calls. */
export const GHQ_TIMEOUT_MS = 10_000;
/** How long a ghq scan is reused before running ghq again. */
export const GHQ_CACHE_TTL_MS = 15_000;
/** How long the Paseo project and workspace lists are reused between searches. */
export const PASEO_INDEX_TTL_MS = 4_000;
const WORKSPACE_PAGE_SIZE = 500;
const MAX_WORKSPACE_PAGES = 20;

// ---------------------------------------------------------------------------
// Binary resolution

/** Common install locations, checked after PATH: Nix, Homebrew, /usr/local, and `go install`. */
export function ghqFallbackPaths(deps: Pick<SystemDeps, "homedir" | "username" | "platform" | "env">): string[] {
  const p = pathApi(deps.platform);
  if (deps.platform === "win32") {
    return [
      deps.env.GOPATH ? p.join(deps.env.GOPATH, "bin", "ghq.exe") : "",
      p.join(deps.homedir, "go", "bin", "ghq.exe"),
      deps.env.USERPROFILE ? p.join(deps.env.USERPROFILE, "scoop", "shims", "ghq.exe") : "",
    ].filter((entry) => entry.length > 0);
  }
  const candidates = [
    deps.username ? `/etc/profiles/per-user/${deps.username}/bin/ghq` : "",
    p.join(deps.homedir, ".nix-profile", "bin", "ghq"),
    "/run/current-system/sw/bin/ghq",
    "/nix/var/nix/profiles/default/bin/ghq",
    "/opt/homebrew/bin/ghq",
    "/usr/local/bin/ghq",
    "/home/linuxbrew/.linuxbrew/bin/ghq",
    deps.env.GOPATH ? p.join(deps.env.GOPATH.split(":")[0] ?? "", "bin", "ghq") : "",
    p.join(deps.homedir, "go", "bin", "ghq"),
    p.join(deps.homedir, ".local", "bin", "ghq"),
  ];
  return [...new Set(candidates.filter((entry) => entry.length > 0))];
}

export interface GhqBinaryResolution {
  binary: string | null;
  searched: string[];
  error?: string;
}

/** Uses the configured path when set; otherwise searches PATH and the common install locations. */
export function resolveGhqBinary(
  override: string,
  deps: Pick<SystemDeps, "env" | "platform" | "homedir" | "username" | "isExecutable">,
): GhqBinaryResolution {
  const configured = override.trim();
  if (configured) {
    const expanded = expandHome(configured, deps.homedir, deps.platform);
    const p = pathApi(deps.platform);
    if (!p.isAbsolute(expanded)) {
      return {
        binary: null,
        searched: [expanded],
        error: `The configured ghq path must be absolute: ${configured}`,
      };
    }
    if (deps.isExecutable(expanded)) return { binary: expanded, searched: [expanded] };
    return {
      binary: null,
      searched: [expanded],
      error: `The configured ghq path is not an executable file: ${expanded}`,
    };
  }
  const lookup = findExecutable("ghq", ghqFallbackPaths(deps), deps);
  if (lookup.path) return { binary: lookup.path, searched: lookup.searched };
  return {
    binary: null,
    searched: lookup.searched,
    error: "ghq was not found on PATH or in the usual install locations. Install ghq, or set its path in Settings.",
  };
}

// ---------------------------------------------------------------------------
// Scanning

export interface GhqScan {
  ok: boolean;
  roots: string[];
  ghqBinary: string | null;
  repos: ParsedGhqRepo[];
  error?: string;
}

/** Runs `ghq root --all` (falling back to `ghq root`) and `ghq list --full-path`. */
export async function scanGhq(binary: string, deps: SystemDeps): Promise<GhqScan> {
  const env = childEnv(binary, deps);
  const run = (args: string[]) => deps.exec(binary, args, { env, timeout: GHQ_TIMEOUT_MS });

  let roots: string[] = [];
  let rootError: string | undefined;
  try {
    roots = parseGhqRoots((await run(["root", "--all"])).stdout);
  } catch (error) {
    rootError = describeExecError(error, "ghq root --all", GHQ_TIMEOUT_MS);
  }
  if (roots.length === 0) {
    try {
      roots = parseGhqRoots((await run(["root"])).stdout);
      rootError = undefined;
    } catch (error) {
      rootError ??= describeExecError(error, "ghq root", GHQ_TIMEOUT_MS);
    }
  }

  let listStdout: string;
  try {
    listStdout = (await run(["list", "--full-path"])).stdout;
  } catch (error) {
    return {
      ok: false,
      roots,
      ghqBinary: binary,
      repos: [],
      error: describeExecError(error, "ghq list", GHQ_TIMEOUT_MS),
    };
  }

  const repos = parseGhqOutput(listStdout, roots);
  // Roots only shape relative paths; a list without roots still works with the fallback parser.
  return rootError && repos.length === 0
    ? { ok: false, roots, ghqBinary: binary, repos, error: rootError }
    : { ok: true, roots, ghqBinary: binary, repos };
}

// ---------------------------------------------------------------------------
// Paseo state

/** The parts of the Paseo SDK this module reads. The server `paseo` client satisfies it. */
export interface PaseoReader {
  projects: {
    list(): Promise<{
      projects: readonly { projectId: string; projectDisplayName: string; projectRootPath: string }[];
    }>;
  };
  workspaces: {
    list(options?: { page?: { limit: number; cursor?: string } }): Promise<{
      entries: readonly PaseoWorkspaceLike[];
      pageInfo: { nextCursor: string | null; hasMore: boolean };
    }>;
  };
}

export interface PaseoWorkspaceLike {
  id: string;
  projectId: string;
  projectRootPath?: string;
  workspaceDirectory?: string;
  archivingAt?: string | null;
  project?: { checkout?: { mainRepoRoot?: string | null } | null } | null;
}

export interface PaseoProjectEntry {
  projectId: string;
  name: string;
  path: string;
}

export interface PaseoIndex {
  projects: PaseoProjectEntry[];
  workspaces: PaseoWorkspaceLike[];
  error?: string;
}

export async function readPaseoIndex(paseo: PaseoReader): Promise<PaseoIndex> {
  const errors: string[] = [];
  let projects: PaseoProjectEntry[] = [];
  try {
    const result = await paseo.projects.list();
    projects = result.projects.map((project) => ({
      projectId: project.projectId,
      name: project.projectDisplayName,
      path: project.projectRootPath,
    }));
  } catch (error) {
    errors.push(`Could not read Paseo projects: ${errorText(error)}`);
  }

  const workspaces: PaseoWorkspaceLike[] = [];
  try {
    let cursor: string | undefined;
    for (let page = 0; page < MAX_WORKSPACE_PAGES; page += 1) {
      const result = await paseo.workspaces.list({
        page: cursor ? { limit: WORKSPACE_PAGE_SIZE, cursor } : { limit: WORKSPACE_PAGE_SIZE },
      });
      workspaces.push(...result.entries);
      if (!result.pageInfo.hasMore || !result.pageInfo.nextCursor) break;
      cursor = result.pageInfo.nextCursor;
    }
  } catch (error) {
    errors.push(`Could not read Paseo workspaces: ${errorText(error)}`);
  }

  return errors.length > 0 ? { projects, workspaces, error: errors.join(" ") } : { projects, workspaces };
}

/** `path.resolve` without trailing separators; Windows paths compare case-insensitively. */
export function normalizePathKey(value: string, platform: NodeJS.Platform): string {
  const p = pathApi(platform);
  const resolved = p.resolve(value);
  return platform === "win32" ? resolved.toLowerCase() : resolved;
}

/** Keys a path matches under: its normalized form and, when different, its canonical form. */
export function pathKeys(value: string, deps: Pick<SystemDeps, "platform" | "realpath">): string[] {
  const keys = [normalizePathKey(value, deps.platform)];
  const real = deps.realpath(value);
  if (real) {
    const realKey = normalizePathKey(real, deps.platform);
    if (!keys.includes(realKey)) keys.push(realKey);
  }
  return keys;
}

/** Finds the Paseo project registered at exactly `target`, if any. */
export function findProjectForPath(
  projects: readonly PaseoProjectEntry[],
  target: string,
  deps: Pick<SystemDeps, "platform" | "realpath">,
): PaseoProjectEntry | null {
  const targetKeys = new Set(pathKeys(target, deps));
  for (const project of projects) {
    if (!project.path) continue;
    if (pathKeys(project.path, deps).some((key) => targetKeys.has(key))) return project;
  }
  return null;
}

/**
 * Adds `registered`, `projectId`, and `workspaceCount` to each repository. A repository with a
 * project counts that project's active workspaces; one without counts workspaces rooted at it.
 */
export function enrichRepos(
  repos: readonly ParsedGhqRepo[],
  index: PaseoIndex,
  deps: Pick<SystemDeps, "platform" | "realpath">,
  repoKeyCache?: Map<string, string[]>,
): GhqRepo[] {
  const keysOf = (value: string) => {
    const cached = repoKeyCache?.get(value);
    if (cached) return cached;
    const keys = pathKeys(value, deps);
    repoKeyCache?.set(value, keys);
    return keys;
  };

  const projectByKey = new Map<string, PaseoProjectEntry>();
  for (const project of index.projects) {
    if (!project.path) continue;
    for (const key of keysOf(project.path)) if (!projectByKey.has(key)) projectByKey.set(key, project);
  }

  const countByProject = new Map<string, number>();
  const countByPath = new Map<string, number>();
  for (const workspace of index.workspaces) {
    if (workspace.archivingAt) continue;
    countByProject.set(workspace.projectId, (countByProject.get(workspace.projectId) ?? 0) + 1);
    const roots = new Set<string>();
    for (const candidate of [
      workspace.projectRootPath,
      workspace.project?.checkout?.mainRepoRoot ?? undefined,
      workspace.workspaceDirectory,
    ]) {
      if (candidate) roots.add(normalizePathKey(candidate, deps.platform));
    }
    for (const key of roots) countByPath.set(key, (countByPath.get(key) ?? 0) + 1);
  }

  return repos.map((repo) => {
    const keys = keysOf(repo.fullPath);
    let project: PaseoProjectEntry | undefined;
    for (const key of keys) {
      project = projectByKey.get(key);
      if (project) break;
    }
    const workspaceCount = project
      ? (countByProject.get(project.projectId) ?? 0)
      : Math.max(0, ...keys.map((key) => countByPath.get(key) ?? 0));
    return {
      ...repo,
      registered: Boolean(project),
      projectId: project?.projectId ?? null,
      workspaceCount,
    };
  });
}

// ---------------------------------------------------------------------------
// Service with caches

export interface ListReposResult {
  ok: boolean;
  roots: string[];
  ghqBinary: string | null;
  repos: GhqRepo[];
  error?: string;
}

export interface SearchReposResult {
  repos: GhqRepo[];
  error?: string;
}

export interface GhqServiceOptions {
  ghqTtlMs?: number;
  paseoTtlMs?: number;
}

export function createGhqService(deps: SystemDeps, options: GhqServiceOptions = {}) {
  const ghqTtl = options.ghqTtlMs ?? GHQ_CACHE_TTL_MS;
  const paseoTtl = options.paseoTtlMs ?? PASEO_INDEX_TTL_MS;

  // Each cache has a generation. Invalidation bumps it and drops the in-flight read, so a read
  // that started before the invalidation can neither repopulate the cache nor be joined later.
  let scanGeneration = 0;
  let scanCache: { key: string; at: number; scan: GhqScan } | null = null;
  let scanInflight: { key: string; generation: number; promise: Promise<GhqScan> } | null = null;
  let indexGeneration = 0;
  let indexCache: { at: number; index: PaseoIndex } | null = null;
  let indexInflight: { generation: number; promise: Promise<PaseoIndex> } | null = null;
  // Canonical path lookups are cached per scan: they hit the disk once per repository.
  let repoKeyCache = new Map<string, string[]>();

  function invalidateScan() {
    scanGeneration += 1;
    scanCache = null;
    scanInflight = null;
  }

  function invalidateIndex() {
    indexGeneration += 1;
    indexCache = null;
    indexInflight = null;
  }

  async function scan(ghqPath: string, forceRefresh: boolean): Promise<GhqScan> {
    const key = ghqPath.trim();
    if (forceRefresh) invalidateScan();
    const now = deps.now();
    if (scanCache && scanCache.key === key && now - scanCache.at < ghqTtl) return scanCache.scan;
    if (scanInflight && scanInflight.key === key && scanInflight.generation === scanGeneration) {
      return scanInflight.promise;
    }

    const generation = scanGeneration;
    const promise = (async (): Promise<GhqScan> => {
      const resolution = resolveGhqBinary(key, deps);
      if (!resolution.binary) {
        return { ok: false, roots: [], ghqBinary: null, repos: [], error: resolution.error };
      }
      try {
        return await scanGhq(resolution.binary, deps);
      } catch (error) {
        return { ok: false, roots: [], ghqBinary: resolution.binary, repos: [], error: errorText(error) };
      }
    })();
    scanInflight = { key, generation, promise };
    try {
      const result = await promise;
      if (generation === scanGeneration) {
        scanCache = { key, at: deps.now(), scan: result };
        repoKeyCache = new Map();
      }
      return result;
    } finally {
      if (scanInflight?.promise === promise) scanInflight = null;
    }
  }

  async function paseoIndex(paseo: PaseoReader, refresh: boolean): Promise<PaseoIndex> {
    if (refresh) invalidateIndex();
    const now = deps.now();
    if (indexCache && now - indexCache.at < paseoTtl) return indexCache.index;
    if (indexInflight && indexInflight.generation === indexGeneration) return indexInflight.promise;

    const generation = indexGeneration;
    const promise = readPaseoIndex(paseo);
    indexInflight = { generation, promise };
    try {
      const index = await promise;
      if (generation === indexGeneration) indexCache = { at: deps.now(), index };
      return index;
    } finally {
      if (indexInflight?.promise === promise) indexInflight = null;
    }
  }

  return {
    /**
     * `forceRefresh` rescans ghq and re-reads Paseo state; `refreshIndex` re-reads only Paseo state,
     * for example right after a workspace was created.
     */
    async listRepos(
      paseo: PaseoReader,
      input: { ghqPath: string; forceRefresh?: boolean; refreshIndex?: boolean },
    ): Promise<ListReposResult> {
      const forceRefresh = input.forceRefresh === true;
      const result = await scan(input.ghqPath, forceRefresh);
      if (!result.ok) return { ok: false, roots: result.roots, ghqBinary: result.ghqBinary, repos: [], error: result.error };
      const index = await paseoIndex(paseo, forceRefresh || input.refreshIndex === true);
      const repos = enrichRepos(result.repos, index, deps, repoKeyCache);
      return index.error
        ? { ok: true, roots: result.roots, ghqBinary: result.ghqBinary, repos, error: index.error }
        : { ok: true, roots: result.roots, ghqBinary: result.ghqBinary, repos };
    },

    async searchRepos(
      paseo: PaseoReader,
      input: { ghqPath: string; query: string; limit?: number },
    ): Promise<SearchReposResult> {
      const result = await scan(input.ghqPath, false);
      if (!result.ok) return { repos: [], error: result.error };
      const limit = Math.min(MAX_SEARCH_LIMIT, Math.max(1, input.limit ?? DEFAULT_SEARCH_LIMIT));
      const index = await paseoIndex(paseo, false);
      // Enrich before ranking: registration breaks ties between equal scores.
      const enriched = enrichRepos(result.repos, index, deps, repoKeyCache);
      const repos = filterAndRankRepos(enriched, input.query, limit);
      return index.error ? { repos, error: index.error } : { repos };
    },

    /**
     * Drops cached Paseo projects and workspaces, including a read already in flight. Call it when
     * projects or workspaces change: after registering, and from workspace create and archive hooks.
     */
    invalidatePaseoIndex() {
      invalidateIndex();
    },

    /** Drops every cache, for example when the ghq path changes. */
    invalidateAll() {
      invalidateScan();
      invalidateIndex();
      repoKeyCache = new Map();
    },
  };
}

export type GhqService = ReturnType<typeof createGhqService>;

export function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}
