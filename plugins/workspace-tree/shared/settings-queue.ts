// Optimistic settings writes as a queue of updater functions.
// Keep this module free of runtime imports: tests load it directly with Node.

export type Updater<T> = (current: T) => T;

export function composeUpdaters<T>(base: T, updaters: readonly Updater<T>[]): T {
  return updaters.reduce((value, update) => update(value), base);
}

/** What one `useSettings` instance last reported. */
export interface SettingsSnapshot<T> {
  readonly values: T;
  readonly revision: string;
  save(values: T, revision: string): Promise<boolean>;
  reload(): Promise<void>;
}

export interface SettingsQueue<T> {
  /** Report the stored document; call on every ready render of any instance. */
  observe(snapshot: SettingsSnapshot<T>): void;
  enqueue(update: Updater<T>): void;
  /**
   * The last observed values with every unsaved and unconfirmed update applied, or `fallback`
   * before anything is observed. Always composes onto the queue's own snapshot, so an update is
   * never applied twice.
   */
  view(fallback: T): T;
  /** Changes whenever `view` may return something different. */
  version(): number;
  subscribe(listener: () => void): () => void;
  /** Number of updates not yet confirmed by a new stored revision. */
  pendingCount(): number;
}

/** Retries per batch before it is dropped; each retry re-applies the updaters to fresh values. */
export const MAX_SAVE_ATTEMPTS = 3;

/**
 * After a rejected save and its reload, how long to wait for a render that reports the reloaded
 * revision before retrying anyway (an invalid document can keep its revision forever).
 */
export const RELOAD_GRACE_MS = 500;

export interface SettingsQueueOptions {
  onDrop?(error: unknown): void;
  /** Defaults to `setTimeout` with RELOAD_GRACE_MS. */
  schedule?(run: () => void): void;
}

/**
 * Each batch is composed onto the newest observed values and saved against that revision, so
 * concurrent writers are never overwritten and conflicts are still detected. The queue lives
 * outside React: a batch saved by a component that then unmounts still drains once any instance
 * reports the next revision.
 */
export function createSettingsQueue<T>(options: SettingsQueueOptions = {}): SettingsQueue<T> {
  const schedule = options.schedule ?? ((run: () => void) => void setTimeout(run, RELOAD_GRACE_MS));
  let snapshot: SettingsSnapshot<T> | null = null;
  let pending: Updater<T>[] = [];
  let inFlight: Updater<T>[] = [];
  /** Saved, but no snapshot with a newer revision observed yet. */
  let unconfirmed: Updater<T>[] = [];
  /** The revision a save started from; drain waits until a different revision is observed. */
  let awaiting: string | null = null;
  let saving = false;
  let attempts = 0;
  let currentVersion = 0;
  const listeners = new Set<() => void>();

  const notify = () => {
    currentVersion += 1;
    for (const listener of listeners) listener();
  };

  const drain = () => {
    if (saving || awaiting !== null || snapshot === null || pending.length === 0) return;
    const base = snapshot;
    const batch = pending;
    pending = [];
    inFlight = batch;
    saving = true;
    const settle = (ok: boolean, error?: unknown) => {
      saving = false;
      inFlight = [];
      // The store may already have re-rendered with the new revision before the promise settled.
      const stillStale = snapshot === null || snapshot.revision === base.revision;
      if (ok) {
        attempts = 0;
        if (stillStale) {
          unconfirmed = [...unconfirmed, ...batch];
          awaiting = base.revision;
        }
      } else {
        attempts += 1;
        if (attempts >= MAX_SAVE_ATTEMPTS) {
          attempts = 0;
          options.onDrop?.(error ?? new Error("Settings save was rejected"));
        } else {
          // Re-apply the same updaters to whatever the store holds after a reload.
          pending = [...batch, ...pending];
        }
        if (stillStale) {
          awaiting = base.revision;
          void base
            .reload()
            .catch(() => {})
            .finally(() =>
              schedule(() => {
                // An invalid document keeps its revision; stop waiting so the queue cannot stall.
                if (awaiting === base.revision) {
                  awaiting = null;
                  drain();
                }
              }),
            );
        }
      }
      notify();
      drain();
    };
    base.save(composeUpdaters(base.values, batch), base.revision).then(
      (ok) => settle(ok),
      (error) => settle(false, error),
    );
  };

  return {
    observe(next) {
      const revisionChanged = snapshot === null || snapshot.revision !== next.revision;
      snapshot = next;
      if (awaiting !== null && next.revision !== awaiting) {
        awaiting = null;
        unconfirmed = [];
      }
      if (revisionChanged) notify();
      if (revisionChanged || pending.length) drain();
    },
    enqueue(update) {
      pending.push(update);
      notify();
      drain();
    },
    view(fallback) {
      return composeUpdaters(snapshot?.values ?? fallback, [...unconfirmed, ...inFlight, ...pending]);
    },
    version: () => currentVersion,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    pendingCount: () => unconfirmed.length + inFlight.length + pending.length,
  };
}
