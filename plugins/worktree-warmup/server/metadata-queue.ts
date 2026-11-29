// Serialized, coalescing writes per key. No imports so tests can load it directly.

interface Queue<Value> {
  /** Newest value waiting to be written; replaced while it waits, so stale writes are skipped. */
  pending: { value: Value } | null;
  chain: Promise<void>;
}

/**
 * Writes for one key run one at a time in order. A value queued while an earlier write is in
 * flight replaces any value still waiting, so only the newest one is written next.
 */
export function createCoalescingWriter<Value>(
  write: (key: string, value: Value) => Promise<void>,
  log: (message: string, error?: unknown) => void = () => {},
) {
  const queues = new Map<string, Queue<Value>>();

  return {
    enqueue(key: string, value: Value): void {
      let queue = queues.get(key);
      if (!queue) {
        queue = { pending: null, chain: Promise.resolve() };
        queues.set(key, queue);
      }
      const alreadyQueued = queue.pending !== null;
      queue.pending = { value };
      if (alreadyQueued) return;
      const owner = queue;
      owner.chain = owner.chain.then(async () => {
        const job = owner.pending;
        owner.pending = null;
        if (!job) return;
        try {
          await write(key, job.value);
        } catch (error) {
          log("Writing workspace metadata failed", error);
        }
      });
    },

    /** Resolves after every queued write has finished. */
    async flush(): Promise<void> {
      await Promise.all([...queues.values()].map((queue) => queue.chain));
    },
  };
}
