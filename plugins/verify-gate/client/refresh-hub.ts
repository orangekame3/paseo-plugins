// Pure fan-out with one listener per key. No imports so tests can load it directly.

interface Attachment {
  count: number;
  listener: () => void;
}

/**
 * Many components can attach for the same key (for example every workspace row sharing one
 * QueryClient); the key gets a single listener, so one `request()` calls it once.
 */
export function createRefreshHub<Key extends object>() {
  const attachments = new WeakMap<Key, Attachment>();
  // WeakMap is not iterable; keep the live listeners separately.
  const live = new Set<Attachment>();

  return {
    /** Attaches `listener` for `key` unless one is already attached. Returns the detach function. */
    attach(key: Key, listener: () => void): () => void {
      let attachment = attachments.get(key);
      if (attachment) {
        attachment.count += 1;
      } else {
        attachment = { count: 1, listener };
        attachments.set(key, attachment);
        live.add(attachment);
      }
      const owned = attachment;
      let detached = false;
      return () => {
        if (detached) return;
        detached = true;
        owned.count -= 1;
        if (owned.count === 0) {
          attachments.delete(key);
          live.delete(owned);
        }
      };
    },

    request(): void {
      for (const attachment of [...live]) attachment.listener();
    },

    /** Number of distinct keys attached. */
    get size(): number {
      return live.size;
    },
  };
}
