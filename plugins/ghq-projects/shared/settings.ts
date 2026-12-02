import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

/** Host-scoped settings: the ghq binary and repositories live on the daemon machine. */
export const ghqSettings = defineSettings({
  id: "ghq",
  scope: "host",
  version: 1,
  schema: z.object({
    /** Absolute path to the ghq executable. Empty auto-detects it from PATH and common locations. */
    ghqPath: z.string().default(""),
    /** What the New workspace GHQ field creates when it creates a workspace directly. */
    defaultIsolation: z.enum(["worktree", "local"]).default("worktree"),
    /** Shows the GHQ field on the New workspace screen. */
    showNewWorkspaceItem: z.boolean().default(true),
    /** What picking a repository in the New workspace GHQ field does. */
    newWorkspaceAction: z.enum(["register", "create-workspace"]).default("register"),
  }),
});

export type GhqSettingsValues = z.output<typeof ghqSettings.schema>;

/** Values used while the stored document is loading, invalid, or unreadable. */
export const DEFAULT_GHQ_SETTINGS: GhqSettingsValues = {
  ghqPath: "",
  defaultIsolation: "worktree",
  showNewWorkspaceItem: true,
  newWorkspaceAction: "register",
};
