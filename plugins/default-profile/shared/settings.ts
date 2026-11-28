import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

/** Host-scoped preferences shared by every client connected to the same host. */
export const defaultProfileSettings = defineSettings({
  id: "defaults",
  scope: "host",
  version: 1,
  schema: z.object({
    defaultProfileId: z.string().nullable().default(null),
    applyToNewWorkspace: z.boolean().default(true),
    applyToDraft: z.boolean().default(true),
    showComposerSwitcher: z.boolean().default(true),
  }),
});

export type DefaultProfileSettingsValues = z.output<typeof defaultProfileSettings.schema>;
