import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const CLEANUP_SETTINGS_SCREEN_ID = "cleanup";

export const INACTIVE_DAYS_RANGE = { min: 1, max: 365 } as const;
export const CHECK_INTERVAL_MINUTES_RANGE = { min: 5, max: 1440 } as const;
export const MERGED_PR_GRACE_HOURS_RANGE = { min: 0, max: 168 } as const;
export const DEFAULT_IGNORED_UNTRACKED_FILES = ["paseo.json"] as const;
const MAX_IGNORED_UNTRACKED_FILES = 100;

/**
 * Splits a comma or newline separated list of repository-relative paths,
 * trimming blanks and duplicates. A leading "./" is dropped.
 */
export function parsePathList(text: string): string[] {
  const seen = new Set<string>();
  for (const part of text.split(/[,\n]/)) {
    const path = part.trim().replace(/^\.\/+/, "");
    if (path) seen.add(path);
  }
  return [...seen];
}

export function formatPathList(paths: readonly string[]): string {
  return paths.join(", ");
}

// Accepts either a stored array or a comma separated string, and always yields an array.
const pathListSchema = z.preprocess(
  (value) =>
    typeof value === "string"
      ? parsePathList(value)
      : Array.isArray(value)
        ? parsePathList(value.filter((item) => typeof item === "string").join("\n"))
        : value,
  z.array(z.string().min(1)).max(MAX_IGNORED_UNTRACKED_FILES),
);

export const cleanupSettingsSchema = z.object({
  enabled: z.boolean().default(true),
  inactiveDays: z
    .number()
    .int()
    .min(INACTIVE_DAYS_RANGE.min)
    .max(INACTIVE_DAYS_RANGE.max)
    .default(8),
  checkIntervalMinutes: z
    .number()
    .int()
    .min(CHECK_INTERVAL_MINUTES_RANGE.min)
    .max(CHECK_INTERVAL_MINUTES_RANGE.max)
    .default(60),
  /** Scheduled runs archive unmerged workspaces past `inactiveDays`. Manual runs always do. */
  autoArchiveStale: z.boolean().default(true),
  /** Detect worktrees whose branch has a merged GitHub pull request and archive them. */
  autoArchiveMergedPrs: z.boolean().default(true),
  mergedPrGraceHours: z
    .number()
    .int()
    .min(MERGED_PR_GRACE_HOURS_RANGE.min)
    .max(MERGED_PR_GRACE_HOURS_RANGE.max)
    .default(0),
  skipDirtyWorktrees: z.boolean().default(true),
  includeLocalCheckouts: z.boolean().default(true),
  /** Untracked paths, relative to the worktree root, that never count as local work. */
  ignoredUntrackedFiles: pathListSchema.default([...DEFAULT_IGNORED_UNTRACKED_FILES]),
});

export type CleanupSettingsValues = z.output<typeof cleanupSettingsSchema>;

export const cleanupSettings = defineSettings({
  id: "cleanup",
  scope: "host",
  version: 1,
  schema: cleanupSettingsSchema,
});
