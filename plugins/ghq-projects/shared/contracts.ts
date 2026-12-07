import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";

// Keep this module free of relative imports: tests load it directly with Node.

export const ghqRepoSchema = z.object({
  /** Absolute path on the host, as ghq printed it. */
  fullPath: z.string(),
  /** Path under its ghq root with `/` separators, such as `github.com/owner/name`. */
  relativePath: z.string(),
  host: z.string(),
  /** Owner, or the group path for nested layouts such as `group/subgroup`. Empty when unknown. */
  owner: z.string(),
  name: z.string(),
  /** The ghq root the repository lives under. */
  root: z.string(),
  /** A Paseo project exists for this exact directory. */
  registered: z.boolean(),
  projectId: z.string().nullable(),
  /** Active (not archiving) Paseo workspaces of this repository's project. */
  workspaceCount: z.number().int().min(0),
});
export type GhqRepo = z.infer<typeof ghqRepoSchema>;

/** Every ghq repository on the host, enriched with Paseo registration state. */
export const listGhqReposRpc = defineRpc({
  name: "ghq.list-repos",
  input: z.object({
    /** Rescan ghq and re-read Paseo projects and workspaces. */
    forceRefresh: z.boolean().optional(),
    /** Re-read Paseo projects and workspaces only, such as after creating a workspace. */
    refreshIndex: z.boolean().optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    roots: z.array(z.string()),
    ghqBinary: z.string().nullable(),
    repos: z.array(ghqRepoSchema),
    error: z.string().optional(),
  }),
});

export const MAX_SEARCH_LIMIT = 200;
export const DEFAULT_SEARCH_LIMIT = 50;

/** Ranked search over ghq repositories, used by the New workspace field. */
export const searchGhqReposRpc = defineRpc({
  name: "ghq.search-repos",
  input: z.object({
    query: z.string().max(500),
    limit: z.number().int().min(1).max(MAX_SEARCH_LIMIT).optional(),
  }),
  output: z.object({
    repos: z.array(ghqRepoSchema),
    error: z.string().optional(),
  }),
});

/** Registers a directory as a Paseo project without creating a workspace. */
export const registerGhqProjectRpc = defineRpc({
  name: "ghq.register-project",
  input: z.object({ path: z.string().min(1) }),
  output: z.object({
    ok: z.boolean(),
    alreadyRegistered: z.boolean(),
    projectId: z.string().optional(),
    name: z.string().optional(),
    error: z.string().optional(),
  }),
});
