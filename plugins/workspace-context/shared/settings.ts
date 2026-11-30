import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

// Keep this module free of relative imports: tests load it directly with Node.

export const MIN_LABEL_LENGTH = 16;
export const MAX_LABEL_LENGTH = 80;
export const DEFAULT_LABEL_LENGTH = 48;

/** Host-scoped: every client connected to a daemon shows the same context labels. */
export const workspaceContextSettings = defineSettings({
  id: "config",
  scope: "host",
  version: 1,
  schema: z.object({
    showHeaderButton: z.boolean().default(true),
    showComposerPill: z.boolean().default(true),
    /** Include the workspace name when it differs from the project name. */
    showWorkspaceName: z.boolean().default(true),
    /** Include `@ branch` when the branch is known. */
    showBranch: z.boolean().default(true),
    maxLabelLength: z.number().int().min(MIN_LABEL_LENGTH).max(MAX_LABEL_LENGTH).default(DEFAULT_LABEL_LENGTH),
  }),
});

export type WorkspaceContextSettingsValues = z.output<typeof workspaceContextSettings.schema>;

export const DEFAULT_SETTINGS: WorkspaceContextSettingsValues = workspaceContextSettings.schema.parse({});

/** Clamps a label length into the accepted range, rounding to a whole number. */
export function clampLabelLength(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_LABEL_LENGTH;
  return Math.min(MAX_LABEL_LENGTH, Math.max(MIN_LABEL_LENGTH, Math.round(value)));
}
