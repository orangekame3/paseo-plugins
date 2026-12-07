import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

// Keep this module free of relative imports: tests load it directly with Node.

export const SORT_ORDERS = ["recent", "created", "name"] as const;
export type SortOrder = (typeof SORT_ORDERS)[number];

export const HOST_MODES = ["multi", "always", "never"] as const;
export const ROLE_MODES = ["active", "all", "never"] as const;
export type RoleMode = (typeof ROLE_MODES)[number];
export type HostMode = (typeof HOST_MODES)[number];

// Mirrors of QUICK_FILTERS and OLDER_AFTER_DAYS in tree-model.ts (no relative imports here).
export const QUICK_FILTER_VALUES = ["all", "active", "attention", "worktrees"] as const;
export const OLDER_AFTER_DAYS_VALUES = [0, 1, 3, 7] as const;

/** Device-scoped: tree layout and collapse state are personal to each client. */
export const workspaceTreeSettings = defineSettings({
  id: "workspace-tree",
  scope: "device",
  version: 1,
  schema: z.object({
    sortOrder: z.enum(SORT_ORDERS).default("recent"),
    showBranch: z.boolean().default(true),
    showEmptyProjects: z.boolean().default(false),
    showBackgroundWorkspaces: z.boolean().default(false),
    showDefaultSidebarBadges: z.boolean().default(true),
    // Row details. New fields need defaults so documents saved by older versions still parse.
    showDiffStat: z.boolean().default(true),
    showRelativeTime: z.boolean().default(true),
    showStatusLabel: z.boolean().default(true),
    showLabels: z.boolean().default(true),
    showWorkspaceKind: z.boolean().default(true),
    showHost: z.enum(HOST_MODES).default("multi"),
    showRowActions: z.boolean().default(true),
    showAgentRoles: z.enum(ROLE_MODES).default("active"),
    collapsedProjectKeys: z.array(z.string()).default([]),
    collapsedWorkspaceKeys: z.array(z.string()).default([]),
    // Sidebar focus. "all" keeps the full tree.
    quickFilter: z.enum(QUICK_FILTER_VALUES).default("all"),
    // Fold root trees idle for longer than this many days under "Older (N)"; 0 disables it.
    collapseOlderAfterDays: z
      .union([z.literal(0), z.literal(1), z.literal(3), z.literal(7)])
      .default(3),
    // Projects whose Older bucket is open; buckets are closed by default.
    expandedOlderProjectKeys: z.array(z.string()).default([]),
  }),
});

export type WorkspaceTreeSettingsValues = z.output<typeof workspaceTreeSettings.schema>;

export const DEFAULT_SETTINGS: WorkspaceTreeSettingsValues = workspaceTreeSettings.schema.parse({});
