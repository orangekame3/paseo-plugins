import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const MIN_TIMEOUT_SECONDS = 5;
export const MAX_TIMEOUT_SECONDS = 1800;
export const MIN_FILE_SIZE_KB = 1;
export const MAX_FILE_SIZE_KB = 10240;
export const MAX_SETUP_COMMAND_CHARS = 2000;

export const DEFAULT_COPY_PATTERNS = [
  ".env",
  ".env.local",
  ".env.development.local",
  ".envrc",
  ".npmrc",
  ".tool-versions",
  ".mise.toml",
];
export const DEFAULT_EXCLUDE_PATTERNS = [".env.example", ".env.sample", ".env.template"];

const patternList = (defaults: string[]) =>
  z
    .array(z.string().min(1).max(200))
    .max(50)
    .default(() => [...defaults]);

/** Host-scoped preferences shared by every client connected to the same host. */
export const worktreeWarmupSettings = defineSettings({
  id: "config",
  scope: "host",
  version: 1,
  schema: z.object({
    /** Run automatically from `worktree.create.after`. */
    enabled: z.boolean().default(true),
    copyFilesEnabled: z.boolean().default(true),
    copyPatterns: patternList(DEFAULT_COPY_PATTERNS),
    excludePatterns: patternList(DEFAULT_EXCLUDE_PATTERNS),
    /** Files already present in the worktree are kept by default. */
    overwriteExisting: z.boolean().default(false),
    maxFileSizeKb: z.number().int().min(MIN_FILE_SIZE_KB).max(MAX_FILE_SIZE_KB).default(1024),
    /** Shell setup is opt-in. */
    setupCommandMode: z.enum(["off", "auto", "custom"]).default("off"),
    customSetupCommand: z.string().max(MAX_SETUP_COMMAND_CHARS).default(""),
    /** When false, the setup command runs detached after the hook returns. */
    waitForSetupCommand: z.boolean().default(false),
    timeoutSeconds: z.number().int().min(MIN_TIMEOUT_SECONDS).max(MAX_TIMEOUT_SECONDS).default(180),
    showWorkspaceBadges: z.boolean().default(true),
  }),
});

export type WorktreeWarmupSettingsValues = z.output<typeof worktreeWarmupSettings.schema>;

/** Values used while the stored document is loading, invalid, or unreadable. */
export function defaultSettings(): WorktreeWarmupSettingsValues {
  return worktreeWarmupSettings.schema.parse({});
}
