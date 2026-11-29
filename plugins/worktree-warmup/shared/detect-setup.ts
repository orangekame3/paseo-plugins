// Pure setup command resolution and output cleanup. No Node, React Native, or relative imports.

export type SetupCommandMode = "off" | "auto" | "custom";
export type SetupCommandSource = "custom" | "detected";

export interface ResolvedSetupCommand {
  command: string;
  source: SetupCommandSource;
  /** Short human description of why this command was chosen. */
  reason: string;
}

export interface ResolveSetupInput {
  mode: SetupCommandMode;
  customCommand?: string | null;
  /** Names of regular files present in the worktree root. */
  filesPresent: ReadonlySet<string>;
  /**
   * Set when the user explicitly asked for setup (for example `/warmup setup`). With mode `off`,
   * this falls back to detection instead of returning null.
   */
  force?: boolean;
}

/** Detection rules in priority order. The first rule with a present file wins. */
export const SETUP_DETECTION_RULES: readonly { files: readonly string[]; command: string }[] = [
  { files: ["bun.lock", "bun.lockb"], command: "bun install --frozen-lockfile" },
  { files: ["pnpm-lock.yaml"], command: "pnpm install --frozen-lockfile" },
  { files: ["yarn.lock"], command: "yarn install --frozen-lockfile" },
  { files: ["package-lock.json"], command: "npm ci" },
  { files: ["uv.lock"], command: "uv sync --frozen" },
  { files: ["poetry.lock"], command: "poetry install --no-interaction" },
  { files: ["Cargo.lock"], command: "cargo fetch" },
  { files: ["go.sum"], command: "go mod download" },
];

/** Every file name the daemon checks for in the worktree root before calling `resolveSetupCommand`. */
export const SETUP_DETECTION_FILES: readonly string[] = SETUP_DETECTION_RULES.flatMap((rule) => rule.files);

/** Picks the detected command from lockfiles, or null when none is present. */
export function detectSetupCommand(filesPresent: ReadonlySet<string>): ResolvedSetupCommand | null {
  for (const rule of SETUP_DETECTION_RULES) {
    const file = rule.files.find((name) => filesPresent.has(name));
    if (file) return { command: rule.command, source: "detected", reason: `Detected from ${file}` };
  }
  return null;
}

/** Resolves the setup command deterministically. Null means no setup command runs. */
export function resolveSetupCommand(input: ResolveSetupInput): ResolvedSetupCommand | null {
  switch (input.mode) {
    case "custom": {
      const custom = input.customCommand?.trim();
      if (custom) return { command: custom, source: "custom", reason: "Custom command from settings" };
      return input.force ? detectSetupCommand(input.filesPresent) : null;
    }
    case "auto":
      return detectSetupCommand(input.filesPresent);
    case "off":
    default:
      return input.force ? detectSetupCommand(input.filesPresent) : null;
  }
}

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
 * Keeps the end of the output, where installers print errors and summaries. The result is never
 * longer than `maxChars`, including the omission marker, and starts on a line boundary when one is close.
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
