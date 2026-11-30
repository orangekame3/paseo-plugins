import { defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

// Keep this module free of relative imports: tests load it directly with Node.

/** The display settings every client needs to label header buttons and composer pills. */
export const contextSettingsEventSchema = z.object({
  showHeaderButton: z.boolean(),
  showComposerPill: z.boolean(),
  showWorkspaceName: z.boolean(),
  showBranch: z.boolean(),
  maxLabelLength: z.number(),
});
export type ContextSettingsEvent = z.infer<typeof contextSettingsEventSchema>;

/** Pushes the settings now and again whenever any client changes them. */
export const contextSettingsSubscription = defineSubscription({
  name: "workspace-context.settings.watch",
  input: z.object({}),
  event: contextSettingsEventSchema,
});
