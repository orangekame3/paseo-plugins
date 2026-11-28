// Coordinates automatic profile application between every mounted copy of the composer item.
// A scope is one composer setup: host + composer context + New workspace project. Paseo may mount
// several copies of the item for one scope (inline toolbar and overflow sheet), and on mobile it
// mounts and unmounts the item each time the overflow sheet opens and closes.
//
// Pure so it can be unit tested. Keep this module free of imports.

/**
 * `pending`: the default has not been applied yet.
 * `applied`: an automatic apply ran to completion.
 * `user-touched`: the user chose a profile or changed the composer; never auto-apply again.
 */
export type ScopeStatus = "pending" | "applied" | "user-touched";

/** The composer as the registry sees it. */
export interface ScopeState {
  /** Deterministic string of every field a profile can change. */
  readonly snapshot: string;
  /** False while Paseo has not loaded the composer's provider yet. */
  readonly hydrated: boolean;
}

/**
 * How an automatic apply ended.
 * `completed`: record the scope as applied.
 * `interrupted`: leave it pending so another copy or a later mount can finish.
 * `user-touched`: the user changed the composer mid-apply; never auto-apply again.
 */
export type AutoApplyOutcome = "completed" | "interrupted" | "user-touched";

export interface ScopeHandle {
  readonly key: string;
  status(): ScopeStatus;
  /**
   * Reports the composer's current state. While the baseline is not hydrated, changes are Paseo
   * initializing the composer and become the baseline. Once it is hydrated, any change we did not
   * make marks the scope user-touched immediately.
   */
  observe(state: ScopeState): void;
  /**
   * Starts an automatic apply when the scope is pending, the composer is hydrated, no other copy is
   * applying, and the composer still matches the baseline. Returns an operation token or `null`.
   */
  beginAutoApply(state: ScopeState): number | null;
  /** Ends this copy's automatic apply. Ignored when this copy no longer owns it. */
  finishAutoApply(op: number, outcome: AutoApplyOutcome, state: ScopeState): void;
  /** Records a manual profile choice. Cancels automatic and earlier explicit operations in every copy. */
  beginExplicit(): number;
  /** False once a newer operation started in any copy or this handle detached. */
  isCurrent(op: number): boolean;
  /** Call on unmount or when the scope key changes. */
  detach(state: ScopeState): void;
}

export interface ScopeRegistry {
  attach(key: string, state: ScopeState): ScopeHandle;
  /**
   * Calls `listener` when a copy gives up an unfinished automatic apply (it unmounted or was
   * interrupted mid-apply) while other copies of the scope remain mounted, so one can take over.
   */
  subscribe(key: string, listener: () => void): () => void;
}

export interface ScopeRegistryOptions {
  /** Clock, in milliseconds. */
  now(): number;
  /** A remount this soon after the last copy detached continues the same scope. */
  graceMs: number;
  /**
   * A finished scope (applied or user-touched) is also continued when a copy remounts within this
   * window and the composer is unchanged since the last copy detached, such as a reopened sheet.
   */
  sessionMs: number;
}

interface Entry {
  status: ScopeStatus;
  generation: number;
  baseline: ScopeState;
  holders: Set<number>;
  applying: number | null;
  releasedAt: number | null;
  lastSnapshot: string;
}

export function createScopeRegistry(options: ScopeRegistryOptions): ScopeRegistry {
  const entries = new Map<string, Entry>();
  const listeners = new Map<string, Set<() => void>>();
  let nextToken = 1;

  const notify = (key: string) => {
    for (const listener of [...(listeners.get(key) ?? [])]) listener();
  };

  const isIdle = (entry: Entry) => entry.holders.size === 0 && entry.releasedAt !== null;

  const canContinue = (entry: Entry, state: ScopeState, now: number): boolean => {
    if (!isIdle(entry)) return true;
    const age = now - (entry.releasedAt as number);
    if (age < options.graceMs) return true;
    if (entry.status === "pending") return false;
    return age < options.sessionMs && entry.lastSnapshot === state.snapshot;
  };

  const prune = (now: number) => {
    for (const [key, entry] of entries) {
      if (isIdle(entry) && now - (entry.releasedAt as number) >= options.sessionMs) entries.delete(key);
    }
  };

  return {
    subscribe(key, listener) {
      let set = listeners.get(key);
      if (!set) {
        set = new Set();
        listeners.set(key, set);
      }
      set.add(listener);
      return () => {
        set.delete(listener);
        if (set.size === 0) listeners.delete(key);
      };
    },

    attach(key, state) {
      const now = options.now();
      prune(now);
      const existing = entries.get(key);
      let entry: Entry;
      if (existing && canContinue(existing, state, now)) {
        entry = existing;
      } else {
        entry = {
          status: "pending",
          generation: (existing?.generation ?? 0) + 1,
          baseline: state,
          holders: new Set(),
          applying: null,
          releasedAt: null,
          lastSnapshot: state.snapshot,
        };
        entries.set(key, entry);
      }
      const token = nextToken++;
      entry.holders.add(token);
      entry.releasedAt = null;
      let detached = false;

      const markUserTouched = () => {
        entry.status = "user-touched";
        entry.generation += 1;
        entry.applying = null;
      };

      // Unhydrated to anything is Paseo initializing; any change from a hydrated baseline is the user.
      const reconcile = (current: ScopeState): boolean => {
        if (current.snapshot === entry.baseline.snapshot) return true;
        if (!entry.baseline.hydrated) {
          entry.baseline = current;
          return true;
        }
        markUserTouched();
        return false;
      };

      return {
        key,
        status: () => entry.status,
        observe(current) {
          if (detached) return;
          entry.lastSnapshot = current.snapshot;
          // Mid-apply changes are checked field by field by the apply itself.
          if (entry.status !== "pending" || entry.applying !== null) return;
          reconcile(current);
        },
        beginAutoApply(current) {
          if (detached || entry.status !== "pending" || entry.applying !== null) return null;
          if (!reconcile(current) || !current.hydrated) return null;
          entry.applying = token;
          return entry.generation;
        },
        finishAutoApply(op, outcome, current) {
          if (detached || entry.applying !== token || entry.generation !== op) return;
          entry.applying = null;
          entry.lastSnapshot = current.snapshot;
          if (outcome === "completed") {
            entry.status = "applied";
          } else if (outcome === "user-touched") {
            markUserTouched();
          } else {
            entry.baseline = current;
            if (entry.holders.size > 1) notify(key);
          }
        },
        beginExplicit() {
          markUserTouched();
          return entry.generation;
        },
        isCurrent(op) {
          return !detached && entry.generation === op;
        },
        detach(current) {
          if (detached) return;
          detached = true;
          entry.holders.delete(token);
          entry.lastSnapshot = current.snapshot;
          let unfinished = false;
          if (entry.applying === token) {
            entry.applying = null;
            if (entry.status === "pending") {
              entry.baseline = current;
              unfinished = true;
            }
          }
          if (entry.holders.size === 0) entry.releasedAt = options.now();
          else if (unfinished) notify(key);
        },
      };
    },
  };
}

/** What `runAutoApply` needs from the composer and the profile. */
export interface AutoApplyDriver {
  /** The composer's state now. */
  read(): ScopeState;
  /** True when the composer already has everything the default profile sets. */
  isSatisfied(): boolean;
  /** Applies the profile, checking `isCancelled` before each setter. */
  apply(isCancelled: () => boolean): Promise<AutoApplyOutcome>;
}

/**
 * Tries to run the automatic apply for one copy. Returns `null` when this copy must not apply
 * now, otherwise a promise of how it ended. A rejected apply counts as completed so a failing
 * provider is not retried in a loop.
 */
export function runAutoApply(scope: ScopeHandle, driver: AutoApplyDriver): Promise<AutoApplyOutcome> | null {
  const state = driver.read();
  const op = scope.beginAutoApply(state);
  if (op === null) return null;
  if (!driver.isSatisfied()) {
    const isCancelled = () => !scope.isCurrent(op);
    return driver
      .apply(isCancelled)
      .catch((): AutoApplyOutcome => (isCancelled() ? "interrupted" : "completed"))
      .then((outcome) => {
        const final: AutoApplyOutcome = outcome === "completed" && isCancelled() ? "interrupted" : outcome;
        scope.finishAutoApply(op, final, driver.read());
        return final;
      });
  }
  scope.finishAutoApply(op, "completed", state);
  return Promise.resolve("completed");
}
