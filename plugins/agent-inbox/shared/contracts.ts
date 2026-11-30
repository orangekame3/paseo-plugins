import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

// Keep this module free of relative imports: tests load it directly with Node.

export const INBOX_KINDS = ["approval", "question", "error", "completed"] as const;
export const inboxKindSchema = z.enum(INBOX_KINDS);
export type InboxKind = z.infer<typeof inboxKindSchema>;

/** Where an item came from: a permission request, a finished turn, or the initial agent sync. */
export const inboxSourceSchema = z.enum(["permission", "turn", "sync"]);
export type InboxSource = z.infer<typeof inboxSourceSchema>;

export const permissionActionSchema = z.object({
  id: z.string(),
  label: z.string(),
  behavior: z.enum(["allow", "deny"]),
  variant: z.enum(["primary", "secondary", "danger"]).optional(),
});

/** The subset of `AgentPermissionRequest` needed to describe and answer a request. */
export const inboxPermissionSchema = z.object({
  id: z.string(),
  name: z.string(),
  kind: z.string(),
  title: z.string().optional(),
  description: z.string().optional(),
  input: z.record(z.string(), z.unknown()).optional(),
  actions: z.array(permissionActionSchema).optional(),
});
export type InboxPermission = z.infer<typeof inboxPermissionSchema>;

export const inboxItemSchema = z.object({
  id: z.string(),
  kind: inboxKindSchema,
  source: inboxSourceSchema,
  agentId: z.string(),
  agentTitle: z.string(),
  provider: z.string().nullable(),
  workspaceId: z.string().nullable(),
  workspaceName: z.string().nullable(),
  projectName: z.string().nullable(),
  branch: z.string().nullable(),
  background: z.boolean(),
  /** The agent has a parent agent that handles it. Defaults to false for items saved before this field existed. */
  isSubagent: z.boolean().default(false),
  /** Short headline, such as the tool name or "Turn finished". */
  title: z.string(),
  /** One-line preview for sidebar rows. */
  preview: z.string(),
  /** Longer text for the popover and Inbox cards. */
  body: z.string(),
  turnId: z.string().nullable(),
  requestId: z.string().nullable(),
  permission: inboxPermissionSchema.nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  read: z.boolean(),
  readAt: z.string().nullable(),
});
export type InboxItem = z.infer<typeof inboxItemSchema>;

export const inboxSnapshotSchema = z.object({
  items: z.array(inboxItemSchema),
  revision: z.number().int().min(0),
  updatedAt: z.string(),
  /** Last error from syncing with the live agent list, if any. */
  syncError: z.string().nullable(),
});
export type InboxSnapshot = z.infer<typeof inboxSnapshotSchema>;

/** Aliases matching the naming used in the plugin brief. */
export const InboxItemSchema = inboxItemSchema;
export const InboxSnapshotSchema = inboxSnapshotSchema;

/** Pushes the full snapshot once on subscribe and again after every change. */
export const inboxStreamSubscription = defineSubscription({
  name: "inbox.stream",
  input: z.object({}),
  event: inboxSnapshotSchema,
});

/** Marks one item, every item of one agent, or every unread item as read. */
export const markReadRpc = defineRpc({
  name: "inbox.mark-read",
  input: z.union([
    z.object({ itemId: z.string() }),
    z.object({ agentId: z.string() }),
    z.object({ all: z.literal(true) }),
  ]),
  output: z.object({ updated: z.number().int().min(0) }),
});

export const dismissItemRpc = defineRpc({
  name: "inbox.dismiss",
  input: z.object({ itemId: z.string() }),
  output: z.object({ removed: z.boolean() }),
});

export const clearReadRpc = defineRpc({
  name: "inbox.clear-read",
  input: z.object({}),
  output: z.object({ removed: z.number().int().min(0) }),
});

/** Resyncs the inbox with the host's live agent list. */
export const refreshInboxRpc = defineRpc({
  name: "inbox.refresh",
  input: z.object({}),
  output: z.object({ ok: z.boolean(), error: z.string().nullable() }),
});
