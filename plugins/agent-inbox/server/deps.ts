// The real shared implementations injected into the store. Tests build the same object from the
// `.ts` sources directly.
import { buildPreview, classifyTurnMessage, extractFinalAssistantText, truncate } from "../shared/classifier";
import { inboxItemSchema } from "../shared/contracts";
import { describePermission, pruneInboxItems, sanitizePermission } from "../shared/inbox-model";
import type { InboxStoreDeps } from "./store";

export const inboxStoreDeps: InboxStoreDeps = {
  classifyTurnMessage,
  extractFinalAssistantText,
  buildPreview,
  truncate,
  sanitizePermission,
  describePermission,
  pruneInboxItems,
  parseItem(value) {
    const result = inboxItemSchema.safeParse(value);
    return result.success ? result.data : null;
  },
};
