// Pure helpers shared by the daemon and tests. No Node, React Native, or relative imports.

export type ResolvedCommandSource = "explicit" | "configured" | "detected";

export interface ResolveCommandInput {
  /** Command typed after `/verify`, highest precedence. */
  explicitCommand?: string | null;
  /** `defaultCommand` from settings. */
  configuredCommand?: string | null;
  /** Names of files present in the working directory root. */
  filesPresent: ReadonlySet<string>;
  /** `scripts` from package.json when it parsed. */
  packageJsonScripts?: Readonly<Record<string, unknown>> | null;
  taskfileText?: string | null;
  makefileText?: string | null;
}

export interface ResolvedCommand {
  command: string;
  source: ResolvedCommandSource;
  /** Short human description of why this command was chosen. */
  reason: string;
}

/** The placeholder `npm init` writes. Running it always fails, so it never counts as a test script. */
const NPM_PLACEHOLDER_TEST = /no test specified/i;

function usableScript(scripts: Readonly<Record<string, unknown>> | null | undefined, name: string): boolean {
  if (!scripts) return false;
  const value = scripts[name];
  if (typeof value !== "string" || value.trim() === "") return false;
  if (name === "test" && NPM_PLACEHOLDER_TEST.test(value)) return false;
  return true;
}

function packageRunner(files: ReadonlySet<string>): string {
  if (files.has("bun.lock") || files.has("bun.lockb")) return "bun run";
  if (files.has("pnpm-lock.yaml")) return "pnpm run";
  return "npm run";
}

/**
 * True when a Taskfile declares a `check` task directly inside the top-level `tasks:` block.
 * Keys under other top-level blocks such as `vars:` and deeper nested keys do not count.
 */
export function taskfileHasCheck(text: string | null | undefined): boolean {
  if (!text) return false;
  const lines = text.split(/\r?\n/);
  let inTasks = false;
  let taskIndent: string | null = null;
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    const indent = /^[ \t]*/.exec(line)?.[0] ?? "";
    if (indent === "") {
      // A new top-level key opens or closes the tasks block.
      inTasks = /^tasks\s*:\s*(#.*)?$/.test(line);
      taskIndent = null;
      continue;
    }
    if (!inTasks) continue;
    // The first indented line fixes how deep task names sit.
    taskIndent ??= indent;
    if (indent !== taskIndent) continue;
    if (/^["']?check["']?\s*:/.test(trimmed)) return true;
  }
  return false;
}

/** True when a Makefile declares a `test` rule. Variable assignments such as `test := x` do not count. */
export function makefileHasTest(text: string | null | undefined): boolean {
  if (!text) return false;
  return /^test\s*:(?![=:])/m.test(text) || /^(?:[\w.-]+\s+)+test\s*:(?![=:])/m.test(text);
}

/**
 * Picks the verification command deterministically. Returns null when nothing safe is known, so
 * callers skip instead of guessing.
 */
export function resolveVerificationCommand(input: ResolveCommandInput): ResolvedCommand | null {
  const explicit = input.explicitCommand?.trim();
  if (explicit) return { command: explicit, source: "explicit", reason: "Command given to /verify" };

  const configured = input.configuredCommand?.trim();
  if (configured) return { command: configured, source: "configured", reason: "Default command from settings" };

  const files = input.filesPresent;

  if (files.has("package.json")) {
    const scripts = input.packageJsonScripts;
    const run = packageRunner(files);
    const hasTypecheck = usableScript(scripts, "typecheck");
    const hasTest = usableScript(scripts, "test");
    if (hasTypecheck && hasTest) {
      return {
        command: `${run} typecheck && ${run} test`,
        source: "detected",
        reason: "package.json typecheck and test scripts",
      };
    }
    if (usableScript(scripts, "check")) {
      return { command: `${run} check`, source: "detected", reason: "package.json check script" };
    }
    if (hasTest) return { command: `${run} test`, source: "detected", reason: "package.json test script" };
    if (hasTypecheck) {
      return { command: `${run} typecheck`, source: "detected", reason: "package.json typecheck script" };
    }
  }

  if (files.has("pyproject.toml")) {
    const command = files.has("uv.lock") ? "uv run pytest" : "pytest";
    return { command, source: "detected", reason: "pyproject.toml" };
  }

  if (files.has("Cargo.toml")) return { command: "cargo test", source: "detected", reason: "Cargo.toml" };

  if (files.has("go.mod")) return { command: "go test ./...", source: "detected", reason: "go.mod" };

  if ((files.has("Taskfile.yaml") || files.has("Taskfile.yml")) && taskfileHasCheck(input.taskfileText)) {
    return { command: "task check", source: "detected", reason: "Taskfile check task" };
  }

  if (files.has("Makefile") && makefileHasTest(input.makefileText)) {
    return { command: "make test", source: "detected", reason: "Makefile test target" };
  }

  return null;
}

/** Files the daemon checks for before calling `resolveVerificationCommand`. */
export const DETECTION_FILES = [
  "package.json",
  "bun.lock",
  "bun.lockb",
  "pnpm-lock.yaml",
  "pyproject.toml",
  "uv.lock",
  "Cargo.toml",
  "go.mod",
  "Taskfile.yaml",
  "Taskfile.yml",
  "Makefile",
] as const;

// CSI sequences, OSC sequences (BEL or ST terminated), and two-byte escapes.
// eslint-disable-next-line no-control-regex
const ANSI_PATTERN = /\u001B\[[0-?]*[ -/]*[@-~]|\u001B\][^\u0007\u001B]*(?:\u0007|\u001B\\)?|\u001B[@-Z\\-_]/g;
// Remaining C0 controls other than tab and newline, plus DEL.
// eslint-disable-next-line no-control-regex
const CONTROL_PATTERN = /[\u0000-\u0008\u000B-\u001F\u007F]/g;

/** Removes ANSI escapes, resolves carriage-return redraws, and drops other control characters. */
export function stripAnsi(text: string): string {
  const withoutAnsi = text.replace(ANSI_PATTERN, "");
  const lines = withoutAnsi.replace(/\r\n/g, "\n").split("\n");
  // A bare carriage return redraws the line: keep what was drawn last.
  const resolved = lines.map((line) => {
    if (!line.includes("\r")) return line;
    const parts = line.split("\r").filter((part) => part.length > 0);
    return parts.length > 0 ? parts[parts.length - 1] : "";
  });
  return resolved.join("\n").replace(CONTROL_PATTERN, "");
}

export interface TruncatedOutput {
  text: string;
  truncated: boolean;
}

/**
 * Keeps the end of the output, where test runners print failures and summaries. The result is
 * never longer than `maxChars`, including the omission marker, and starts on a line boundary when
 * one is close.
 */
export function truncateOutputTail(text: string, maxChars = 4000, alreadyTruncated = false): TruncatedOutput {
  const limit = Math.max(0, Math.floor(maxChars));
  const clean = stripAnsi(text).replace(/\s+$/, "");
  if (clean.length <= limit && !alreadyTruncated) return { text: clean, truncated: false };
  if (clean.length <= limit) {
    const marker = "[earlier output omitted]\n";
    if (marker.length + clean.length <= limit) return { text: marker + clean, truncated: true };
  }

  const omittedMarker = (count: number) => `[${count} earlier characters omitted]\n`;
  // Reserve room for the widest marker this input can produce.
  const reserve = omittedMarker(clean.length).length;
  if (limit <= reserve) return { text: clean.slice(clean.length - limit), truncated: true };

  let tail = clean.slice(clean.length - (limit - reserve));
  const newline = tail.indexOf("\n");
  // Start at the next full line when it costs little.
  if (newline >= 0 && newline < Math.min(200, tail.length / 4)) tail = tail.slice(newline + 1);
  const omitted = clean.length - tail.length;
  return { text: omittedMarker(omitted) + tail, truncated: true };
}

const SHORTSTAT_PATTERN =
  /(\d+)\s+files?\s+changed(?:,\s*(\d+)\s+insertions?\(\+\))?(?:,\s*(\d+)\s+deletions?\(-\))?/;

export interface ShortStat {
  files: number;
  insertions: number;
  deletions: number;
}

/** Sums every `git diff --shortstat` line in `text`. Returns null when none is present. */
export function parseShortStatCounts(text: string | null | undefined): ShortStat | null {
  if (!text) return null;
  let found = false;
  const total: ShortStat = { files: 0, insertions: 0, deletions: 0 };
  for (const line of text.split(/\r?\n/)) {
    const match = SHORTSTAT_PATTERN.exec(line);
    if (!match) continue;
    found = true;
    total.files += Number(match[1]);
    // `git` omits the insertions or deletions clause when its count is zero.
    if (match[2] !== undefined) total.insertions += Number(match[2]);
    if (match[3] !== undefined) total.deletions += Number(match[3]);
  }
  return found ? total : null;
}

function plural(count: number, singular: string, pluralForm: string): string {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

/**
 * Normalizes `git diff --shortstat` output into one line such as
 * `3 files changed, 42 insertions(+), 7 deletions(-)`. Untracked files are appended when given.
 */
export function parseGitShortStat(text: string | null | undefined, untrackedFiles = 0): string | null {
  const counts = parseShortStatCounts(text);
  const parts: string[] = [];
  if (counts && counts.files > 0) {
    parts.push(plural(counts.files, "file changed", "files changed"));
    if (counts.insertions > 0) parts.push(plural(counts.insertions, "insertion(+)", "insertions(+)"));
    if (counts.deletions > 0) parts.push(plural(counts.deletions, "deletion(-)", "deletions(-)"));
  }
  if (untrackedFiles > 0) parts.push(plural(untrackedFiles, "untracked file", "untracked files"));
  return parts.length > 0 ? parts.join(", ") : null;
}

/** Counts `??` entries in `git status --porcelain` output. */
export function countUntracked(porcelain: string): number {
  return porcelain.split(/\r?\n/).filter((line) => line.startsWith("??")).length;
}

/** True when `git status --porcelain` reports any change, tracked or not. */
export function porcelainHasChanges(porcelain: string): boolean {
  return porcelain.split(/\r?\n/).some((line) => line.trim().length > 0);
}
