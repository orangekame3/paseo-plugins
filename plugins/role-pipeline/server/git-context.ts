// Reads a bounded git summary for worker prompts. Never throws: a missing repo or git binary
// yields a summary that says so.
import { execFile } from "node:child_process";
import type { GitContext } from "./orchestrator";

const GIT_TIMEOUT_MS = 10_000;
const MAX_STATUS_LINES = 40;
const MAX_OUTPUT_BYTES = 256 * 1024;

export type GitRunner = (args: readonly string[], cwd: string) => Promise<{ ok: boolean; stdout: string }>;

export const runGit: GitRunner = (args, cwd) =>
  new Promise((resolve) => {
    execFile(
      "git",
      [...args],
      { cwd, timeout: GIT_TIMEOUT_MS, maxBuffer: MAX_OUTPUT_BYTES, windowsHide: true, env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } },
      (error, stdout) => resolve({ ok: !error, stdout: typeof stdout === "string" ? stdout : String(stdout ?? "") }),
    );
  });

/** Collects branch, porcelain status, and diff shortstat. Falls back to `--cached` when HEAD is missing. */
export async function readGitContext(cwd: string | null, git: GitRunner = runGit): Promise<GitContext> {
  if (!cwd) return { available: false, branch: null, statusLines: [], totalChanged: 0, shortstat: null };
  const [branch, status, diff] = await Promise.all([
    git(["rev-parse", "--abbrev-ref", "HEAD"], cwd),
    git(["status", "--porcelain"], cwd),
    git(["diff", "HEAD", "--shortstat"], cwd),
  ]);
  if (!status.ok) return { available: false, branch: null, statusLines: [], totalChanged: 0, shortstat: null };
  let shortstat = diff.ok ? diff.stdout.trim() : "";
  if (!diff.ok) {
    // A repository without commits has no HEAD; staged changes are the next best summary.
    const cached = await git(["diff", "--cached", "--shortstat"], cwd);
    shortstat = cached.ok ? cached.stdout.trim() : "";
  }
  const lines = status.stdout.split("\n").filter((line) => line.trim().length > 0);
  return {
    available: true,
    branch: branch.ok ? branch.stdout.trim() || null : null,
    statusLines: lines.slice(0, MAX_STATUS_LINES),
    totalChanged: lines.length,
    shortstat: shortstat || null,
  };
}
