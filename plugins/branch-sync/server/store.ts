// In-memory sync records keyed by canonical path, plus a coalescing metadata writer.
import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import type { SyncRecord, SyncSummary, SyncTrigger } from "../shared/contracts";
import { summarize } from "../shared/presentation";
import type { SyncOutcome } from "./git-sync";

const MAX_RECORDS = 500;
/**
 * Worktree requests still waiting for `worktree.create.after` are forgotten after this long, so a
 * creation that failed earlier cannot be matched to a later one. Paseo runs both hooks of one
 * creation well within this window.
 */
export const PENDING_TTL_MS = 60_000;

/**
 * Resolves symlinks in the deepest existing ancestor, so a worktree path seen before git creates
 * it and the real path Paseo reports afterwards end up as the same key.
 */
export async function canonicalPath(path: string): Promise<string> {
  const absolute = resolve(path);
  try {
    return await realpath(absolute);
  } catch {
    const parent = dirname(absolute);
    if (parent === absolute) return absolute;
    return join(await canonicalPath(parent), basename(absolute));
  }
}

export interface PutInput {
  trigger: SyncTrigger;
  path: string;
  workspaceId?: string | null;
  outcome: SyncOutcome;
  startedAt: number;
  /** Set from `worktree.create.before`, so `worktree.create.after` can find the record again. */
  worktree?: { sourceCheckout: string; branch: string };
}

/** What `worktree.create.after` reports about the worktree git actually created. */
export interface CreatedWorktree {
  path: string;
  branch: string;
  sourceCheckout: string;
}

interface PendingWorktree {
  /** Canonical requested path, the record's key until the final path is known. */
  path: string;
  sourceCheckout: string;
  branch: string;
  at: number;
}

/** Paseo makes a taken branch name unique with a numeric suffix, such as `feat` becoming `feat-2`. */
export function isCollisionSuffix(requested: string, actual: string): boolean {
  if (!actual.startsWith(`${requested}-`)) return false;
  return /^[0-9]+$/.test(actual.slice(requested.length + 1));
}

/**
 * The single pending entry whose requested branch is `actual` exactly, else the single one that
 * `actual` extends with a numeric collision suffix. More than one candidate in the deciding pass
 * is ambiguous and returns null rather than guessing.
 */
function pickPending(candidates: readonly PendingWorktree[], actual: string): PendingWorktree | null {
  const exact = candidates.filter((entry) => entry.branch === actual);
  if (exact.length > 0) return exact.length === 1 ? exact[0] : null;
  const suffixed = candidates.filter((entry) => isCollisionSuffix(entry.branch, actual));
  return suffixed.length === 1 ? suffixed[0] : null;
}

export interface SyncStoreOptions {
  /** Clock for pending-entry expiry; tests replace it. */
  now?: () => number;
}

export function createSyncStore(notify: (record: SyncRecord) => void, options: SyncStoreOptions = {}) {
  const now = options.now ?? Date.now;
  const byPath = new Map<string, SyncRecord>();
  const links = new Map<string, string>();
  const pending = new Map<string, PendingWorktree>();

  const linkedTo = (path: string): string | null =>
    [...links.entries()].find(([, linkedPath]) => linkedPath === path)?.[0] ?? null;

  function prunePending(now: number): void {
    for (const [key, entry] of pending) if (now - entry.at > PENDING_TTL_MS) pending.delete(key);
  }

  function save(record: SyncRecord): SyncRecord {
    byPath.delete(record.path);
    byPath.set(record.path, record);
    while (byPath.size > MAX_RECORDS) byPath.delete(byPath.keys().next().value as string);
    notify(record);
    return record;
  }

  return {
    /** Records an outcome; with `worktree` set it also stays pending until the worktree is created. */
    async recordPending(input: PutInput): Promise<SyncRecord> {
      const path = await canonicalPath(input.path);
      if (input.workspaceId) links.set(input.workspaceId, path);
      const { baseRef: _baseRef, ...outcome } = input.outcome;
      if (input.worktree) {
        const sourceCheckout = await canonicalPath(input.worktree.sourceCheckout);
        prunePending(now());
        pending.set(path, { path, sourceCheckout, branch: input.worktree.branch, at: now() });
      }
      const linked = linkedTo(path);
      return save({
        ...outcome,
        id: randomUUID(),
        trigger: input.trigger,
        path,
        workspaceId: input.workspaceId ?? linked,
        at: new Date().toISOString(),
        durationMs: Date.now() - input.startedAt,
      });
    },

    /**
     * Moves a pending worktree record to the path git actually created. Paseo can change the path
     * and branch after `worktree.create.before`, so a record whose requested path does not match
     * is found by source checkout and branch name. Stale and ambiguous matches are declined.
     */
    async relocateWorktree(worktree: CreatedWorktree): Promise<SyncRecord | null> {
      const finalPath = await canonicalPath(worktree.path);
      const source = await canonicalPath(worktree.sourceCheckout);
      prunePending(now());
      if (pending.delete(finalPath)) return byPath.get(finalPath) ?? null;
      const candidates = [...pending.values()].filter((entry) => entry.sourceCheckout === source);
      const match = pickPending(candidates, worktree.branch);
      if (!match) return null;
      pending.delete(match.path);
      const record = byPath.get(match.path);
      if (!record) return null;
      byPath.delete(match.path);
      return save({
        ...record,
        path: finalPath,
        workspaceId: record.workspaceId ?? linkedTo(finalPath),
      });
    },

    /** Links a workspace to the record for its directory, if there is one. */
    async link(workspaceId: string, cwd: string): Promise<SyncRecord | null> {
      const path = await canonicalPath(cwd);
      links.set(workspaceId, path);
      const record = byPath.get(path);
      if (!record) return null;
      return save({ ...record, workspaceId });
    },

    async find(workspaceId: string | null, cwd: string | null): Promise<SyncRecord | null> {
      const linkedPath = workspaceId ? links.get(workspaceId) : undefined;
      const linked = linkedPath ? byPath.get(linkedPath) : undefined;
      if (linked) return linked;
      return cwd ? (byPath.get(await canonicalPath(cwd)) ?? null) : null;
    },

    summaries(): Record<string, SyncSummary> {
      const result: Record<string, SyncSummary> = {};
      for (const record of byPath.values()) {
        if (record.workspaceId) result[record.workspaceId] = summarize(record);
      }
      return result;
    },
  };
}

interface Queue<Value> {
  /** Newest value waiting to be written; replaced while it waits, so stale writes are skipped. */
  pending: { value: Value } | null;
  chain: Promise<void>;
}

/** Serialized writes per key; a value queued behind an in-flight write replaces any waiting one. */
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
