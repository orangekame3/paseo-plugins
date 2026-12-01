// Labels, badges, and input parsing. Type-only imports so tests can load it directly.
import type { SyncRecord, SyncStatus, SyncSummary } from "./contracts";

export type BadgeTone = "muted" | "success" | "warning" | "danger" | "info";
export interface BadgeSpec {
  icon: string;
  label: string;
  tone: BadgeTone;
}

const LABELS: Record<SyncStatus, string> = {
  synced: "Synced",
  "up-to-date": "Up to date",
  behind: "Behind remote",
  "behind-dirty": "Behind, local changes",
  "local-ahead": "Ahead of remote",
  diverged: "Diverged",
  "fetch-failed": "Fetch failed",
  "no-remote": "No remote",
  skipped: "Skipped",
  error: "Sync error",
};

export function statusLabel(status: SyncStatus | null | undefined): string {
  return status ? LABELS[status] : "Not synced yet";
}

export function summarize(record: SyncRecord): SyncSummary {
  return {
    status: record.status,
    branch: record.branch,
    aheadCount: record.aheadCount,
    behindCount: record.behindCount,
    at: record.at,
  };
}

/** The sidebar badge for a summary, or null when there is nothing worth showing. */
export function badgeFor(summary: SyncSummary): BadgeSpec | null {
  switch (summary.status) {
    case "synced":
      return { icon: "RefreshCw", label: "Synced", tone: "success" };
    case "up-to-date":
      return { icon: "Check", label: "Up to date", tone: "muted" };
    case "behind":
    case "behind-dirty":
      return { icon: "ArrowDown", label: `${summary.behindCount} behind`, tone: "warning" };
    case "local-ahead":
      return { icon: "ArrowUp", label: `${summary.aheadCount} ahead`, tone: "info" };
    case "diverged":
      return { icon: "GitFork", label: `Diverged ${summary.aheadCount}/${summary.behindCount}`, tone: "danger" };
    case "fetch-failed":
      return { icon: "CloudOff", label: "Fetch failed", tone: "danger" };
    case "error":
      return { icon: "TriangleAlert", label: "Sync error", tone: "danger" };
    case "no-remote":
    case "skipped":
      return null;
  }
}

/** One sentence describing a record, for the panel and for messages returned to the user. */
export function describeRecord(record: SyncRecord): string {
  const target = record.remote && record.remoteBranch ? `${record.remote}/${record.remoteBranch}` : "the remote";
  const branch = record.branch ?? "this branch";
  switch (record.status) {
    case "synced": {
      if (record.trigger === "branch-off" && record.localBaseUpdated) {
        return `Fast-forwarded local ${branch} by ${plural(record.behindCount, "commit")} from ${target} and branched off it.`;
      }
      if (record.trigger === "branch-off" && record.usedRemoteRef && record.behindCount > 0) {
        const local = record.localBaseDirty
          ? `Local ${branch} has uncommitted changes and was left alone.`
          : record.message
            ? `Local ${branch} was left as it was. ${record.message}`
            : `Local ${branch} was left as it was.`;
        return `Branched off ${target}, ${plural(record.behindCount, "commit")} newer than local ${branch}. ${local}`;
      }
      return record.behindCount > 0
        ? `Fast-forwarded ${branch} by ${plural(record.behindCount, "commit")} from ${target}.`
        : `Fetched the latest ${target}.`;
    }
    case "up-to-date":
      return `${branch} matches ${target}.`;
    case "behind": {
      const behind = `${branch} is ${plural(record.behindCount, "commit")} behind ${target}.`;
      switch (record.reason) {
        case "pull-disabled":
          return `${behind} Fast-forwarding local checkouts is turned off.`;
        case "checked-out-elsewhere":
          return `${behind} It is checked out in another worktree${record.message ? ` (${record.message})` : ""}, so it was not moved.`;
        case "fast-forward-failed":
          return `${behind} The fast-forward failed${record.message ? `: ${record.message}` : "."}`;
        case "out-of-time":
          return `${behind} There was not enough time left to fast-forward it.`;
        default:
          return record.message ? `${behind} ${record.message}` : behind;
      }
    }
    case "behind-dirty":
      return `${branch} is ${plural(record.behindCount, "commit")} behind ${target} but has local changes, so it was not updated.`;
    case "local-ahead":
      return `${branch} has ${plural(record.aheadCount, "local commit")} not on ${target}. Local commits were kept.`;
    case "diverged":
      return `${branch} and ${target} have diverged: ${record.aheadCount} ahead, ${record.behindCount} behind.`;
    case "fetch-failed":
      return `Could not fetch ${target}${record.message ? `: ${record.message}` : "."}`;
    case "no-remote":
      switch (record.reason) {
        case "not-on-remote":
          return `${branch} has no upstream and ${record.remote ?? "origin"} has no branch named ${branch}, so it only exists locally.`;
        case "unknown-remote":
          return `No remote named ${record.remote ?? "this"} is configured.`;
        default:
          return `${branch} has no upstream and the repository has no origin remote.`;
      }
    case "skipped":
      return record.message ?? "Nothing to sync.";
    case "error":
      return record.message ?? "Sync failed.";
  }
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

export function formatTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString();
}

export type IntegerInput = { ok: true; value: number } | { ok: false; error: string };

export function parseIntegerInput(text: string, min: number, max: number): IntegerInput {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return { ok: false, error: `Enter a whole number from ${min} to ${max}.` };
  const value = Number(trimmed);
  if (value < min || value > max) return { ok: false, error: `Use a value from ${min} to ${max}.` };
  return { ok: true, value };
}
