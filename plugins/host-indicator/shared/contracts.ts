import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

// Keep this module free of relative imports: tests load it directly with Node.

/** What a daemon reports about itself, merged with its host-scoped display settings. */
export const hostIdentitySchema = z.object({
  hostname: z.string(),
  platform: z.string(),
  arch: z.string(),
  username: z.string(),
  /** Resolved display label: configured label, else hostname. */
  label: z.string(),
  icon: z.string(),
  tone: z.string(),
  showHeaderButton: z.boolean(),
  showSidebarBadge: z.boolean(),
  showComposerPill: z.boolean(),
});
export type HostIdentity = z.infer<typeof hostIdentitySchema>;

export const getHostIdentityRpc = defineRpc({
  name: "host.identity",
  input: z.object({}),
  output: hostIdentitySchema,
});

/** Pushes the identity now and again whenever any client changes the settings. */
export const hostIdentitySubscription = defineSubscription({
  name: "host.identity.watch",
  input: z.object({}),
  event: hostIdentitySchema,
});
