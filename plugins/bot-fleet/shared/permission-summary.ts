/**
 * Pure permission-request summaries: what the agent wants to do, why the provider asked, which
 * factual side effects are visible in the command or tool, and a short step list for shell
 * commands. No React, React Native, or Node imports so it runs under `node --test`.
 *
 * Cues only describe observable actions (deleting, writing, network, installs, nested code). The
 * summary never claims a command is safe or read-only: shell commands can hide side effects in
 * scripts and subshells, so the absence of a cue means "nothing recognized", not "harmless".
 */

import type { BadgeTone, PermissionRequestLike } from "./fleet-model";

// ---------------------------------------------------------------------------
// Public types

export type ActionCueKey = "deletes" | "remote" | "subshell" | "network" | "installs" | "writes";

export interface ActionCue {
  readonly key: ActionCueKey;
  readonly label: string;
  readonly tone: BadgeTone;
}

export const ACTION_CUES: Readonly<Record<ActionCueKey, ActionCue>> = {
  deletes: { key: "deletes", label: "Deletes files", tone: "danger" },
  remote: { key: "remote", label: "Git push / remote", tone: "danger" },
  subshell: { key: "subshell", label: "Subshell / eval", tone: "warning" },
  network: { key: "network", label: "Network", tone: "warning" },
  installs: { key: "installs", label: "Installs packages", tone: "warning" },
  writes: { key: "writes", label: "Writes files", tone: "info" },
};

/** Most severe first. */
const CUE_ORDER: readonly ActionCueKey[] = ["deletes", "remote", "subshell", "network", "installs", "writes"];

export interface ShellCommandSummary {
  /** Human-readable steps, at most `MAX_STEPS` plus a trailing "+N more steps" entry. */
  readonly steps: readonly string[];
  readonly cues: readonly ActionCue[];
  /** Single-line preview with heredoc bodies elided, capped at `PREVIEW_LIMIT`. */
  readonly preview: string;
}

export interface PermissionSummary {
  /** Badge label: Shell, File edit, File write, Network, Question, Tool, or Permission. */
  readonly kindLabel: string;
  readonly title: string;
  /** What the agent says it wants to do, from the tool input. */
  readonly intent: string | null;
  /** Why the provider or Paseo asked for approval, when distinct from the intent. */
  readonly warning: string | null;
  /** Shortened working directory for display. */
  readonly cwd: string | null;
  readonly cwdFull: string | null;
  readonly steps: readonly string[];
  readonly cues: readonly ActionCue[];
  /** Full command, path, URL, or formatted input, capped at `RAW_TARGET_LIMIT`. */
  readonly rawTarget: string | null;
  /** Short single-line preview of `rawTarget` for the collapsed view. */
  readonly targetPreview: string | null;
  /** True when `targetPreview` does not show all of `rawTarget` (long or multiline). */
  readonly isTargetTruncated: boolean;
}

export const MAX_STEPS = 6;
export const PREVIEW_LIMIT = 220;
export const RAW_TARGET_LIMIT = 4000;
const STEP_LIMIT = 80;
const MAX_NESTING = 3;

// ---------------------------------------------------------------------------
// Small string helpers

function nonEmpty(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/** `/Users/me/src/x` -> `~/src/x`; long paths keep their last two segments. */
export function compactPath(path: string, max = 48): string {
  const home = path.replace(/^\/(?:Users|home)\/[^/]+(?=\/|$)/, "~");
  if (home.length <= max) return home;
  const parts = home.split("/").filter(Boolean);
  if (parts.length <= 2) return clip(home, max);
  return clip(`…/${parts.slice(-2).join("/")}`, max);
}

function listPaths(paths: readonly string[]): string {
  const shown = paths.slice(0, 3).map((path) => compactPath(path));
  const extra = paths.length - shown.length;
  return extra > 0 ? `${shown.join(", ")} +${extra} more` : shown.join(", ");
}

function field(record: unknown, ...keys: string[]): string | null {
  if (!record || typeof record !== "object") return null;
  for (const key of keys) {
    const value = (record as Record<string, unknown>)[key];
    if (typeof value === "string" && value.trim()) return value;
    if (Array.isArray(value) && value.length > 0 && value.every((part) => typeof part === "string")) {
      return value.join(" ");
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Shell scanning

interface Heredoc {
  readonly delimiter: string;
  readonly stripTabs: boolean;
  /** Quoted (`<<'EOF'`, `<<"EOF"`, `<<\\EOF`) bodies are literal; unquoted ones expand `$(...)` and backticks. */
  readonly quoted: boolean;
  body: string;
}

interface Segment {
  readonly text: string;
  /** Operator that ends this segment: `&&`, `||`, `;`, `|`, `&`, newline, or null at the end. */
  readonly op: string | null;
  readonly heredocs: readonly Heredoc[];
  /** Inner text of `$(...)`, backticks, `<(...)`, and `( ... )` groups. */
  readonly nested: readonly string[];
}

interface ScanResult {
  readonly segments: readonly Segment[];
  /** Command text with heredoc bodies replaced by an ellipsis. */
  readonly stripped: string;
}

/** Index just past the `)` that closes the `(` at `open`, honoring quotes and nesting. */
function closeParen(text: string, open: number): number {
  let depth = 0;
  let quote: string | null = null;
  for (let i = open; i < text.length; i += 1) {
    const c = text[i];
    if (quote) {
      if (c === "\\" && quote === '"') i += 1;
      else if (c === quote) quote = null;
      continue;
    }
    if (c === "\\") i += 1;
    else if (c === "'" || c === '"') quote = c;
    else if (c === "(") depth += 1;
    else if (c === ")") {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
  }
  return text.length;
}

function closeBacktick(text: string, open: number): number {
  for (let i = open + 1; i < text.length; i += 1) {
    if (text[i] === "\\") i += 1;
    else if (text[i] === "`") return i + 1;
  }
  return text.length;
}

/** Inner text of every `$(...)` and backtick substitution; quotes are literal in heredoc bodies. */
function substitutions(text: string): string[] {
  const found: string[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (c === "\\") {
      i += 1;
    } else if (c === "$" && text[i + 1] === "(") {
      const close = closeParen(text, i + 1);
      found.push(text.slice(i + 2, Math.max(i + 2, close - 1)));
      i = close - 1;
    } else if (c === "`") {
      const close = closeBacktick(text, i);
      found.push(text.slice(i + 1, Math.max(i + 1, close - 1)));
      i = close - 1;
    }
  }
  return found;
}

const DELIMITER_END = /[\s;&|<>()]/;

/**
 * Splits a command into top-level simple commands. Operators inside quotes, subshells, and
 * heredoc bodies never split, and heredoc bodies are kept out of the command text.
 */
function scanShell(command: string): ScanResult {
  const segments: Segment[] = [];
  let buf = "";
  let heredocs: Heredoc[] = [];
  let nested: string[] = [];
  let pending: Heredoc[] = [];
  let stripped = "";
  let quote: string | null = null;
  let i = 0;
  const n = command.length;

  const end = (op: string | null) => {
    const text = buf.trim();
    if (text || heredocs.length > 0) segments.push({ text, op, heredocs, nested });
    buf = "";
    heredocs = [];
    nested = [];
  };

  const emit = (text: string) => {
    buf += text;
    stripped += text;
  };

  const readBodies = (start: number): number => {
    let pos = start;
    for (const doc of pending) {
      const lines: string[] = [];
      let closed = false;
      while (pos < n) {
        const lineEnd = command.indexOf("\n", pos);
        const stop = lineEnd === -1 ? n : lineEnd;
        const line = command.slice(pos, stop);
        pos = lineEnd === -1 ? n : lineEnd + 1;
        const compare = (doc.stripTabs ? line.replace(/^\t+/, "") : line).trimEnd();
        if (compare === doc.delimiter) {
          closed = true;
          break;
        }
        lines.push(line);
      }
      doc.body = lines.join("\n");
      stripped += closed ? ` … ${doc.delimiter}` : " …";
    }
    pending = [];
    return pos;
  };

  while (i < n) {
    const c = command[i];
    const next = command[i + 1];

    if (quote === "'") {
      emit(c);
      if (c === "'") quote = null;
      i += 1;
      continue;
    }
    if (c === "\\") {
      if (next === "\n") {
        emit(" ");
      } else {
        emit(c + (next ?? ""));
      }
      i += 2;
      continue;
    }
    if (c === "$" && next === "(") {
      const close = closeParen(command, i + 1);
      nested.push(command.slice(i + 2, Math.max(i + 2, close - 1)));
      emit(command.slice(i, close));
      i = close;
      continue;
    }
    if (c === "`") {
      const close = closeBacktick(command, i);
      nested.push(command.slice(i + 1, Math.max(i + 1, close - 1)));
      emit(command.slice(i, close));
      i = close;
      continue;
    }
    if (quote === '"') {
      emit(c);
      if (c === '"') quote = null;
      i += 1;
      continue;
    }

    // Unquoted from here on.
    if (c === "'" || c === '"') {
      quote = c;
      emit(c);
      i += 1;
      continue;
    }
    if (c === "#" && (buf === "" || /\s$/.test(buf))) {
      const lineEnd = command.indexOf("\n", i);
      i = lineEnd === -1 ? n : lineEnd;
      continue;
    }
    if (c === "\n") {
      end("\n");
      i = pending.length > 0 ? readBodies(i + 1) : i + 1;
      stripped += "\n";
      continue;
    }
    if (c === ";") {
      stripped += c;
      end(";");
      i += 1;
      continue;
    }
    if (c === "&") {
      if (next === "&") {
        stripped += "&&";
        end("&&");
        i += 2;
        continue;
      }
      if (/[<>]$/.test(buf) || next === ">") {
        emit(c);
        i += 1;
        continue;
      }
      stripped += c;
      end("&");
      i += 1;
      continue;
    }
    if (c === "|") {
      if (next === "|") {
        stripped += "||";
        end("||");
        i += 2;
        continue;
      }
      stripped += next === "&" ? "|&" : "|";
      end("|");
      i += next === "&" ? 2 : 1;
      continue;
    }
    if ((c === "<" || c === ">") && next === "(") {
      const close = closeParen(command, i + 1);
      nested.push(command.slice(i + 2, Math.max(i + 2, close - 1)));
      emit(command.slice(i, close));
      i = close;
      continue;
    }
    if (c === "(") {
      const close = closeParen(command, i);
      nested.push(command.slice(i + 1, Math.max(i + 1, close - 1)));
      emit(command.slice(i, close));
      i = close;
      continue;
    }
    if (c === "<" && next === "<") {
      if (command[i + 2] === "<") {
        emit("<<<");
        i += 3;
        continue;
      }
      let j = i + 2;
      const stripTabs = command[j] === "-";
      if (stripTabs) j += 1;
      while (command[j] === " " || command[j] === "\t") j += 1;
      let delimiter = "";
      let quoted = false;
      const open = command[j];
      if (open === "'" || open === '"') {
        quoted = true;
        const close = command.indexOf(open, j + 1);
        const stop = close === -1 ? n : close;
        delimiter = command.slice(j + 1, stop);
        j = close === -1 ? n : close + 1;
      } else {
        while (j < n && !DELIMITER_END.test(command[j])) {
          if (command[j] === "\\" || command[j] === "'" || command[j] === '"') quoted = true;
          else delimiter += command[j];
          j += 1;
        }
      }
      stripped += command.slice(i, j);
      if (delimiter) {
        const doc: Heredoc = { delimiter, stripTabs, quoted, body: "" };
        heredocs.push(doc);
        pending.push(doc);
      }
      i = j;
      continue;
    }
    emit(c);
    i += 1;
  }
  end(null);
  return { segments, stripped };
}

// ---------------------------------------------------------------------------
// Word tokenizing

interface Redirect {
  readonly op: string;
  readonly target: string;
}

interface SimpleCommand {
  readonly words: readonly string[];
  readonly redirects: readonly Redirect[];
  readonly heredocs: readonly Heredoc[];
  readonly nested: readonly string[];
  readonly text: string;
  /** Position in its pipeline; 0 for the first command. */
  readonly pipeIndex: number;
}

function tokenize(text: string): { words: string[]; redirects: Redirect[] } {
  const words: string[] = [];
  const redirects: Redirect[] = [];
  let word = "";
  let inWord = false;
  let pendingOp: string | null = null;
  let quote: string | null = null;

  const flush = () => {
    if (!inWord) return;
    if (pendingOp) {
      redirects.push({ op: pendingOp, target: word });
      pendingOp = null;
    } else {
      words.push(word);
    }
    word = "";
    inWord = false;
  };

  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quote) {
      if (c === quote) quote = null;
      else if (c === "\\" && quote === '"' && i + 1 < text.length) word += text[++i];
      else word += c;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      inWord = true;
      continue;
    }
    if (c === "\\") {
      if (i + 1 < text.length) word += text[++i];
      inWord = true;
      continue;
    }
    if (c === "$" && text[i + 1] === "(") {
      const close = closeParen(text, i + 1);
      word += text.slice(i, close);
      inWord = true;
      i = close - 1;
      continue;
    }
    if (/\s/.test(c)) {
      flush();
      continue;
    }
    if ((c === ">" || c === "<") && text[i + 1] !== "(") {
      // A digit-only or `&` word right before the operator is a file descriptor.
      if (inWord && !pendingOp && /^(?:\d+|&)$/.test(word)) {
        word = "";
        inWord = false;
      } else {
        flush();
      }
      let op = c;
      if (text[i + 1] === c) {
        op += c;
        i += 1;
        if (c === "<" && text[i + 1] === "<") i += 1;
      } else if (text[i + 1] === "|") {
        i += 1;
      }
      if (text[i + 1] === "&") {
        // `>&2` duplicates a descriptor and opens no file.
        i += 1;
        while (i + 1 < text.length && /[\d-]/.test(text[i + 1])) i += 1;
        continue;
      }
      pendingOp = op;
      continue;
    }
    word += c;
    inWord = true;
  }
  flush();
  return { words, redirects };
}

// ---------------------------------------------------------------------------
// Command classification

type CueSet = Set<ActionCueKey>;

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "fish", "ksh"]);
const INTERPRETERS = new Set(["python", "python3", "node", "deno", "bun", "ruby", "perl", "php", ...SHELLS]);
const FILTERS = new Set([
  "head", "tail", "grep", "egrep", "fgrep", "rg", "sort", "uniq", "wc", "cut", "tr", "column", "jq",
  "less", "more", "cat", "sed", "awk", "nl", "fold", "fmt",
]);
const QUIET = new Set(["true", ":", "set"]);

function base(word: string): string {
  const slash = word.lastIndexOf("/");
  return slash === -1 ? word : word.slice(slash + 1);
}

/** Drops leading assignments and wrappers such as `sudo`, `env`, `time`, or `npx`. */
function unwrap(words: readonly string[]): string[] {
  let rest = [...words];
  for (let guard = 0; guard < 8 && rest.length > 0; guard += 1) {
    while (rest.length > 0 && ASSIGNMENT.test(rest[0])) rest = rest.slice(1);
    const head = base(rest[0] ?? "");
    if (["sudo", "doas", "env", "nohup", "time", "command", "exec", "nice", "npx", "bunx", "uvx"].includes(head)) {
      rest = rest.slice(1);
      while (rest.length > 0 && (rest[0].startsWith("-") || ASSIGNMENT.test(rest[0]))) {
        const flag = rest[0];
        rest = rest.slice(1);
        if (head === "nice" && flag === "-n") rest = rest.slice(1);
        if ((head === "sudo" || head === "doas") && (flag === "-u" || flag === "-g")) rest = rest.slice(1);
      }
      continue;
    }
    if (head === "timeout") {
      rest = rest.slice(1);
      while (rest.length > 0 && rest[0].startsWith("-")) {
        const flag = rest[0];
        rest = rest.slice(1);
        if (flag === "-s" || flag === "-k") rest = rest.slice(1);
      }
      rest = rest.slice(1); // duration
      continue;
    }
    if (head === "xargs") {
      rest = rest.slice(1);
      while (rest.length > 0 && rest[0].startsWith("-")) {
        const flag = rest[0];
        rest = rest.slice(1);
        if (/^-[IdEnLPs]$/.test(flag)) rest = rest.slice(1);
      }
      continue;
    }
    if ((head === "uv" || head === "poetry" || head === "pdm" || head === "pipenv") && rest[1] === "run") {
      rest = rest.slice(2);
      while (rest.length > 0 && rest[0].startsWith("-")) rest = rest.slice(1);
      continue;
    }
    if ((head === "pnpm" || head === "yarn") && (rest[1] === "exec" || rest[1] === "dlx")) {
      rest = rest.slice(2);
      continue;
    }
    break;
  }
  return rest;
}

function positional(words: readonly string[], from = 1): string[] {
  return words.slice(from).filter((word) => !word.startsWith("-"));
}

function preview(words: readonly string[], count = 3): string {
  return clip(oneLine(words.slice(0, count).join(" ")), 48);
}

/** Up to the first non-flag arguments: `npm run typecheck`, `pnpm add zod`. */
function commandLabel(original: readonly string[], core: readonly string[]): string {
  const offset = original.length - core.length;
  const lead = original.slice(offset > 0 ? Math.max(0, offset) : 0);
  const shown: string[] = [];
  for (const word of lead) {
    if (shown.length >= 3) break;
    if (shown.length > 0 && word.startsWith("-")) continue;
    shown.push(word);
  }
  return clip(shown.join(" "), 48);
}

const PACKAGE_MANAGERS = new Set(["npm", "pnpm", "yarn", "bun", "deno"]);
const CHECK_SCRIPT = /(?:type-?check|lint|check|format|fmt|tsc|verify|audit)/i;
const TEST_SCRIPT = /^(?:test|tests|e2e|spec)(?:[:-].*)?$/i;

function isInstall(cmd: string, args: readonly string[]): boolean {
  const sub = args[0] ?? "";
  switch (cmd) {
    case "npm":
      return ["install", "i", "ci", "add", "in", "isntall", "update", "up"].includes(sub);
    case "pnpm":
    case "bun":
      return ["install", "i", "add", "update", "up"].includes(sub);
    case "yarn":
      return sub === "" || sub.startsWith("-") || ["install", "add", "upgrade"].includes(sub);
    case "deno":
      return ["install", "add"].includes(sub);
    case "pip":
    case "pip3":
    case "pipx":
    case "conda":
    case "mamba":
    case "gem":
    case "apt":
    case "apt-get":
    case "dnf":
    case "yum":
    case "apk":
    case "port":
      return sub === "install" || sub === "add";
    case "brew":
      return ["install", "reinstall", "upgrade"].includes(sub);
    case "uv":
      return sub === "sync" || sub === "add" || ((sub === "pip" || sub === "tool") && args[1] === "install");
    case "poetry":
    case "pdm":
    case "pipenv":
      return ["install", "add", "sync"].includes(sub);
    case "cargo":
      return sub === "add" || sub === "install" || sub === "fetch";
    case "go":
      return sub === "get" || sub === "install" || (sub === "mod" && args[1] === "download");
    case "composer":
      return ["install", "require", "update"].includes(sub);
    case "bundle":
      return sub === "install" || sub === "add";
    case "python":
    case "python3":
      return args[0] === "-m" && args[1] === "pip" && args[2] === "install";
    default:
      return false;
  }
}

type RunKind = "test" | "check" | "build" | "script" | null;

function runKind(cmd: string, args: readonly string[]): { kind: RunKind; script?: string } {
  const sub = args[0] ?? "";
  if (PACKAGE_MANAGERS.has(cmd)) {
    if (sub === "test" || sub === "t") return { kind: "test" };
    const script = sub === "run" || sub === "run-script" ? args[1] : cmd === "yarn" || cmd === "pnpm" || cmd === "bun" ? sub : undefined;
    if (cmd === "deno" && ["check", "lint", "fmt"].includes(sub)) return { kind: "check" };
    if (!script) return { kind: null };
    if (TEST_SCRIPT.test(script)) return { kind: "test", script };
    if (/build/i.test(script)) return { kind: "build", script };
    if (CHECK_SCRIPT.test(script)) return { kind: "check", script };
    if (sub === "run" || sub === "run-script") return { kind: "script", script };
    return { kind: null };
  }
  if (["pytest", "jest", "vitest", "mocha", "ava", "tap", "phpunit", "rspec"].includes(cmd)) return { kind: "test" };
  if ((cmd === "python" || cmd === "python3") && args[0] === "-m" && args[1] === "pytest") return { kind: "test" };
  if (cmd === "playwright" && sub === "test") return { kind: "test" };
  if (cmd === "node" && args.includes("--test")) return { kind: "test" };
  if (cmd === "cargo") {
    if (sub === "test" || sub === "nextest") return { kind: "test" };
    if (sub === "build") return { kind: "build" };
    if (["check", "clippy", "fmt"].includes(sub)) return { kind: "check" };
  }
  if (cmd === "go") {
    if (sub === "test") return { kind: "test" };
    if (sub === "build") return { kind: "build" };
    if (sub === "vet" || sub === "fmt") return { kind: "check" };
  }
  if (["tsc", "eslint", "prettier", "biome", "ruff", "mypy", "pyright", "golangci-lint", "shellcheck", "hadolint", "tflint"].includes(cmd)) {
    return { kind: "check" };
  }
  if (["make", "just", "task"].includes(cmd)) {
    const target = positional(args, 0)[0];
    if (target && TEST_SCRIPT.test(target)) return { kind: "test" };
    if (target && CHECK_SCRIPT.test(target)) return { kind: "check" };
    if (!target || /build/i.test(target)) return { kind: "build" };
    return { kind: "script", script: target };
  }
  return { kind: null };
}

function isRemoteHost(arg: string): boolean {
  return /^[^/\s]*@/.test(arg) || /^[A-Za-z0-9._-]+:/.test(arg);
}

function hostOf(words: readonly string[]): string | null {
  for (const word of words) {
    const match = /^[a-z][a-z0-9+.-]*:\/\/([^/\s?#]+)/i.exec(word);
    if (match) return match[1];
  }
  return null;
}

interface CommandResult {
  readonly step: string | null;
  readonly cues: CueSet;
}

function writeTargets(redirects: readonly Redirect[]): { writes: string[]; appends: string[] } {
  const writes: string[] = [];
  const appends: string[] = [];
  for (const redirect of redirects) {
    if (!redirect.op.startsWith(">")) continue;
    if (/^\/dev\/(?:null|stdout|stderr|tty)$/.test(redirect.target)) continue;
    (redirect.op === ">>" ? appends : writes).push(redirect.target);
  }
  return { writes, appends };
}

function analyzeNested(text: string, depth: number, cues: CueSet): void {
  if (depth >= MAX_NESTING) return;
  for (const cue of analyzeShell(text, depth + 1).cues) cues.add(cue);
}

const CONTROL_PREFIX = new Set(["if", "elif", "then", "else", "do", "while", "until", "!", "{"]);
const CONTROL_CLOSE = new Set(["fi", "done", "}", "esac", ")", "else", "then", "do"]);
const LOOP_HEADER = new Set(["for", "select", "case", "function"]);

/** Drops leading `if`/`then`/`do`/`!`/`{` keywords so `then rm -rf out` reads as `rm -rf out`. */
function peelControl(words: readonly string[]): { words: string[]; peeled: boolean } {
  let rest = [...words];
  let braced = false;
  while (rest.length > 0 && CONTROL_PREFIX.has(rest[0])) {
    if (rest[0] === "{") braced = true;
    rest = rest.slice(1);
  }
  const peeled = rest.length !== words.length;
  if (braced && rest[rest.length - 1] === "}") rest = rest.slice(0, -1);
  return { words: rest, peeled };
}

function classify(command: SimpleCommand, depth: number): CommandResult {
  const cues: CueSet = new Set();
  const { redirects, heredocs } = command;
  const control = peelControl(command.words);
  const words = control.words;
  for (const inner of command.nested) {
    cues.add("subshell");
    analyzeNested(inner, depth, cues);
  }
  for (const doc of heredocs) {
    if (doc.quoted) continue;
    for (const inner of substitutions(doc.body)) {
      cues.add("subshell");
      analyzeNested(inner, depth, cues);
    }
  }
  // Bare closers (`fi`, `done`, `}`) and loop headers (`for x in a`) run nothing themselves.
  if ((words.length === 1 && CONTROL_CLOSE.has(words[0])) || LOOP_HEADER.has(words[0] ?? "")) {
    return { step: null, cues };
  }

  const { writes, appends } = writeTargets(redirects);
  if (writes.length > 0 || appends.length > 0) cues.add("writes");

  const core = unwrap(words);
  const cmd = base(core[0] ?? "");
  const args = core.slice(1);
  const label = commandLabel(words, core);

  const withRedirect = (step: string): string => {
    const target = writes[0] ?? appends[0];
    return target ? `${step} > ${compactPath(target)}` : step;
  };

  if (!cmd) {
    if (writes.length > 0) return { step: `Write ${listPaths(writes)}`, cues };
    if (appends.length > 0) return { step: `Append to ${listPaths(appends)}`, cues };
    return { step: null, cues };
  }

  // File output via cat, echo, printf.
  if (["cat", "echo", "printf"].includes(cmd) && (writes.length > 0 || appends.length > 0)) {
    const step = writes.length > 0 ? `Write ${listPaths(writes)}` : `Append to ${listPaths(appends)}`;
    return { step, cues };
  }

  if (heredocs.length > 0 && INTERPRETERS.has(cmd)) {
    cues.add("subshell");
    if (SHELLS.has(cmd)) for (const doc of heredocs) analyzeNested(doc.body, depth, cues);
    return { step: `Run inline ${cmd} script`, cues };
  }

  switch (cmd) {
    case "cd":
    case "pushd": {
      const dir = positional(args, 0)[0];
      if (!dir || dir === "~") return { step: "In ~", cues };
      if (dir === "-") return { step: "In previous directory", cues };
      return { step: `In ${compactPath(dir)}`, cues };
    }
    case "popd":
      return { step: "In previous directory", cues };
    case "mkdir": {
      cues.add("writes");
      return { step: `Create dir ${listPaths(positional(args, 0))}`, cues };
    }
    case "touch":
      cues.add("writes");
      return { step: `Create file ${listPaths(positional(args, 0))}`, cues };
    case "rm":
    case "unlink":
    case "shred":
    case "trash": {
      cues.add("deletes");
      return { step: `Delete ${listPaths(positional(args, 0))}`, cues };
    }
    case "rmdir":
      cues.add("deletes");
      return { step: `Delete dir ${listPaths(positional(args, 0))}`, cues };
    case "cp":
    case "mv":
    case "ln":
    case "install": {
      cues.add("writes");
      const paths = positional(args, 0).filter((arg, index, all) => !(index > 0 && /^-/.test(all[index - 1] ?? "")));
      const verb = cmd === "cp" ? "Copy" : cmd === "mv" ? "Move" : cmd === "ln" ? "Link" : "Install";
      if (paths.length >= 2) {
        return { step: `${verb} ${listPaths(paths.slice(0, -1))} to ${compactPath(paths[paths.length - 1])}`, cues };
      }
      return { step: clip(`${verb} ${listPaths(paths)}`, STEP_LIMIT), cues };
    }
    case "chmod":
    case "chown":
    case "chgrp":
    case "truncate":
      cues.add("writes");
      return { step: `Change ${listPaths(positional(args, 1))} (${cmd})`, cues };
    case "tee": {
      cues.add("writes");
      const files = positional(args, 0);
      const append = args.includes("-a") || args.includes("--append");
      if (files.length === 0) return { step: null, cues };
      return { step: append ? `Append to ${listPaths(files)}` : `Write ${listPaths(files)}`, cues };
    }
    case "sed":
    case "perl": {
      if (args.some((arg) => /^-[a-zA-Z]*i/.test(arg) || arg === "--in-place" || arg.startsWith("--in-place="))) {
        cues.add("writes");
        const files = editedFiles(cmd, args);
        return { step: `Edit ${listPaths(files.length > 0 ? files : ["files"])} in place`, cues };
      }
      if (cmd === "perl" && args.includes("-e")) cues.add("subshell");
      break;
    }
    case "find": {
      if (args.includes("-delete")) cues.add("deletes");
      const exec = args.findIndex((arg) => arg === "-exec" || arg === "-execdir");
      if (exec !== -1) {
        const inner = args.slice(exec + 1, args.indexOf(";", exec) === -1 ? undefined : args.indexOf(";", exec));
        const nestedResult = classify({ ...command, words: inner, redirects: [], nested: [], heredocs: [] }, depth + 1);
        for (const cue of nestedResult.cues) cues.add(cue);
      }
      break;
    }
    case "tar":
      if (args.some((arg) => /^-?[a-zA-Z]*x/.test(arg) && !arg.startsWith("--")) || args.includes("--extract")) {
        cues.add("writes");
      }
      break;
    case "unzip":
    case "gunzip":
    case "patch":
    case "dd":
      cues.add("writes");
      break;
    case "git":
      return { step: withRedirect(`Git: ${preview(core, 4)}`), cues: gitCues(args, cues) };
    case "gh": {
      cues.add("network");
      const [area, action] = positional(args, 0);
      const readOnly = ["view", "list", "status", "diff", "checks", "browse"].includes(action ?? "");
      if (["pr", "release", "repo", "issue", "api", "workflow", "secret"].includes(area ?? "") && !readOnly) {
        if (area !== "api" || args.some((arg) => /^(?:-X|--method|-f|-F|--field|--raw-field|--input)$/.test(arg))) {
          cues.add("remote");
        }
      }
      return { step: withRedirect(`GitHub CLI: ${preview(core, 4)}`), cues };
    }
    case "curl":
    case "wget":
    case "http":
    case "https":
    case "xh": {
      cues.add("network");
      const toStdout = args.includes("-O-") || (args.includes("-O") && args[args.indexOf("-O") + 1] === "-");
      const savesFile =
        cmd === "wget"
          ? !toStdout && !args.includes("--spider")
          : args.some((arg) => /^-[a-zA-Z]*[oO]$/.test(arg) || arg === "--output" || arg === "--remote-name");
      if (savesFile) cues.add("writes");
      const host = hostOf(args);
      return { step: withRedirect(host ? `Fetch ${host} (${cmd})` : `Fetch over network (${cmd})`), cues };
    }
    case "ssh":
    case "mosh":
    case "telnet":
    case "nc":
    case "ftp":
    case "sftp": {
      cues.add("network");
      const host = positional(args, 0)[0];
      if (cmd === "ssh" && positional(args, 0).length > 1) cues.add("subshell");
      return { step: host ? `Connect to ${host} (${cmd})` : `Connect over network (${cmd})`, cues };
    }
    case "scp":
    case "rsync": {
      const paths = positional(args, 0);
      if (paths.some(isRemoteHost)) cues.add("network");
      cues.add("writes");
      if (cmd === "rsync" && args.includes("--delete")) cues.add("deletes");
      const step = paths.length >= 2 ? `Copy ${listPaths(paths.slice(0, -1))} to ${compactPath(paths[paths.length - 1])} (${cmd})` : `Copy files (${cmd})`;
      return { step, cues };
    }
    case "docker":
    case "podman": {
      const sub = positional(args, 0)[0];
      if (sub === "push" || sub === "pull" || sub === "login") cues.add("network");
      if (sub === "push") cues.add("remote");
      if (sub === "rm" || sub === "rmi" || (sub === "system" && args.includes("prune"))) cues.add("deletes");
      break;
    }
    case "eval":
    case "source":
    case ".": {
      cues.add("subshell");
      if (cmd === "eval") analyzeNested(args.join(" "), depth, cues);
      return { step: cmd === "eval" ? "Evaluate generated command (eval)" : `Run ${listPaths(args.slice(0, 1))} in this shell`, cues };
    }
    default:
      break;
  }

  if (SHELLS.has(cmd)) {
    const flag = args.findIndex((arg) => /^-[a-zA-Z]*c$/.test(arg));
    if (flag !== -1) {
      cues.add("subshell");
      analyzeNested(args[flag + 1] ?? "", depth, cues);
      return { step: `Run inline ${cmd} script`, cues };
    }
    if (command.pipeIndex > 0) {
      cues.add("subshell");
      return { step: `Pipe into ${cmd}`, cues };
    }
    const script = positional(args, 0)[0];
    return { step: script ? `Run ${compactPath(script)} (${cmd})` : `Start ${cmd}`, cues };
  }
  if (INTERPRETERS.has(cmd) && args.some((arg) => arg === "-c" || arg === "-e" || arg === "-p" || arg === "eval")) {
    cues.add("subshell");
    if (cmd !== "deno" || args[0] === "eval") return { step: `Run inline ${cmd} code`, cues };
  }

  const npmLike = cmd === "npm" || cmd === "pnpm" || cmd === "yarn" || cmd === "bun" || cmd === "cargo";
  if (npmLike && (args[0] === "publish")) {
    cues.add("network");
    cues.add("remote");
    return { step: `Publish package (${label})`, cues };
  }
  if (isInstall(cmd, args)) {
    cues.add("installs");
    return { step: withRedirect(`Install packages (${label})`), cues };
  }
  const run = runKind(cmd, args);
  switch (run.kind) {
    case "test":
      return { step: withRedirect(`Run tests (${label})`), cues };
    case "check":
      return { step: withRedirect(`Run check (${label})`), cues };
    case "build":
      return { step: withRedirect(`Build (${label})`), cues };
    case "script":
      return { step: withRedirect(`Run script ${run.script} (${label})`), cues };
    default:
      break;
  }

  if (QUIET.has(cmd)) return { step: null, cues };
  if (cmd === "echo" || cmd === "printf") {
    return { step: clip(`Print ${oneLine(args.join(" "))}`, STEP_LIMIT), cues };
  }
  const fallback = (control.peeled ? words.join(" ") : oneLine(command.text)) || core.join(" ");
  return { step: clip(heredocs.length > 0 ? `${fallback} (with inline input)` : fallback, STEP_LIMIT), cues };
}

/** Files named by `sed -i` / `perl -i`, skipping the script and BSD's empty backup suffix. */
function editedFiles(cmd: string, args: readonly string[]): string[] {
  const files: string[] = [];
  let scriptGiven = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "-e" || arg === "--expression" || arg === "-f") {
      scriptGiven = true;
      index += 1;
      continue;
    }
    if (arg.startsWith("-") || arg === "") continue;
    files.push(arg);
  }
  return cmd === "sed" && !scriptGiven ? files.slice(1) : files.filter((file) => !/\s/.test(file));
}

function gitCues(args: readonly string[], cues: CueSet): CueSet {
  let rest = [...args];
  while (rest.length > 0 && rest[0].startsWith("-")) {
    const flag = rest[0];
    rest = rest.slice(1);
    if (flag === "-C" || flag === "-c" || flag === "--git-dir" || flag === "--work-tree") rest = rest.slice(1);
  }
  const sub = rest[0] ?? "";
  const subArgs = rest.slice(1);
  if (sub === "push") cues.add("remote");
  if (sub === "clone" || sub === "fetch" || sub === "pull" || sub === "ls-remote" || sub === "submodule") cues.add("network");
  if (sub === "clean" || sub === "rm" || (sub === "reset" && subArgs.includes("--hard"))) cues.add("deletes");
  if (sub === "branch" && subArgs.some((arg) => arg === "-D" || arg === "-d" || arg === "--delete")) cues.add("deletes");
  if (["checkout", "switch", "restore", "merge", "rebase", "stash", "apply", "am", "cherry-pick", "revert", "pull", "clone", "mv", "init", "worktree"].includes(sub)) {
    cues.add("writes");
  }
  return cues;
}

function pipelines(segments: readonly Segment[]): SimpleCommand[][] {
  const groups: SimpleCommand[][] = [];
  let current: SimpleCommand[] = [];
  for (const segment of segments) {
    const { words, redirects } = tokenize(segment.text);
    current.push({ words, redirects, heredocs: segment.heredocs, nested: segment.nested, text: segment.text, pipeIndex: current.length });
    if (segment.op !== "|") {
      groups.push(current);
      current = [];
    }
  }
  if (current.length > 0) groups.push(current);
  return groups;
}

function analyzeShell(command: string, depth = 0): { steps: string[]; cues: CueSet; stripped: string } {
  const { segments, stripped } = scanShell(command);
  const steps: string[] = [];
  const cues: CueSet = new Set();
  for (const group of pipelines(segments)) {
    group.forEach((simple, index) => {
      const result = classify(simple, depth);
      for (const cue of result.cues) cues.add(cue);
      if (!result.step) return;
      const cmd = base(unwrap(simple.words)[0] ?? "");
      const isFilter = index > 0 && FILTERS.has(cmd) && result.cues.size === 0;
      if (isFilter) return;
      if (steps[steps.length - 1] !== result.step) steps.push(result.step);
    });
  }
  return { steps, cues, stripped };
}

function orderCues(cues: Iterable<ActionCueKey>): ActionCue[] {
  const present = new Set(cues);
  return CUE_ORDER.filter((key) => present.has(key)).map((key) => ACTION_CUES[key]);
}

function capSteps(steps: readonly string[]): string[] {
  if (steps.length <= MAX_STEPS) return [...steps];
  const hidden = steps.length - MAX_STEPS;
  return [...steps.slice(0, MAX_STEPS), `+${hidden} more ${hidden === 1 ? "step" : "steps"}`];
}

/** Splits a shell command into readable steps and factual action cues. */
export function summarizeShellCommand(command: string): ShellCommandSummary {
  const { steps, cues, stripped } = analyzeShell(command);
  return {
    steps: capSteps(steps),
    cues: orderCues(cues),
    preview: clip(oneLine(stripped), PREVIEW_LIMIT),
  };
}

// ---------------------------------------------------------------------------
// Permission requests

type ToolFamily = "question" | "shell" | "edit" | "write" | "web" | "read" | "tool" | "other";

const SHELL_TOOLS = new Set(["bash", "shell", "run_command", "exec_command", "execute", "run_shell_command", "terminal", "local_shell"]);
const EDIT_TOOLS = new Set(["edit", "multiedit", "edit_file", "str_replace", "str_replace_editor", "str_replace_based_edit_tool", "apply_patch", "notebookedit", "replace", "patch"]);
const WRITE_TOOLS = new Set(["write", "write_file", "create_file", "writefile"]);
const WEB_TOOLS = new Set(["webfetch", "websearch", "search_web", "web_search", "fetch", "web_fetch", "google_web_search"]);
const READ_TOOLS = new Set(["read", "read_file", "glob", "grep", "ls", "list_directory", "search", "view"]);

function toolFamily(request: PermissionRequestLike): ToolFamily {
  if (request.kind === "question") return "question";
  const detailType = field(request.detail, "type");
  const name = (request.name ?? "").toLowerCase();
  const short = name.includes("__") ? name.slice(name.lastIndexOf("__") + 2) : name;
  if (detailType === "shell" || SHELL_TOOLS.has(name)) return "shell";
  if (WRITE_TOOLS.has(name)) return "write";
  if (detailType === "edit" || EDIT_TOOLS.has(name)) return "edit";
  if (detailType === "fetch" || WEB_TOOLS.has(name)) return "web";
  if (detailType === "read" || detailType === "search" || READ_TOOLS.has(name)) return "read";
  if (short && (request.kind === "tool" || name.startsWith("mcp__"))) return "tool";
  return "other";
}

const KIND_LABELS: Readonly<Record<ToolFamily, string>> = {
  question: "Question",
  shell: "Shell",
  edit: "File edit",
  write: "File write",
  web: "Network",
  read: "Tool",
  tool: "Tool",
  other: "Permission",
};

/** Phrases providers use when explaining why a request needs approval rather than what it does. */
const SAFETY_NOTE =
  /\b(?:contains?|can(?:no|'|’)t be|cannot|could not|obfuscat|dangerous|unsafe|risk|requires? (?:approval|permission)|not (?:allowed|permitted|in the allow)|outside (?:the )?(?:workspace|project|sandbox|working)|sandbox|escalat|nested|unrecognized|unknown command|expansion|injection|substitution|redirect(?:ion)? to|blocked|denied|policy)\b/i;

function sameText(a: string, b: string): boolean {
  return oneLine(a).toLowerCase() === oneLine(b).toLowerCase();
}

function questionText(input: unknown): string | null {
  const direct = field(input, "question", "prompt", "message");
  if (direct) return direct;
  if (input && typeof input === "object") {
    const questions = (input as Record<string, unknown>).questions;
    if (Array.isArray(questions)) {
      for (const entry of questions) {
        const text = typeof entry === "string" ? nonEmpty(entry) : field(entry, "question", "header");
        if (text) return text;
      }
    }
  }
  return null;
}

function capRaw(text: string): string {
  if (text.length <= RAW_TARGET_LIMIT) return text;
  return `${text.slice(0, RAW_TARGET_LIMIT)}\n… (truncated, ${text.length - RAW_TARGET_LIMIT} more characters)`;
}

/** Input keys already shown as the intent rather than as part of the target. */
const INTENT_KEYS = new Set(["description", "summary", "reason", "justification", "explanation"]);

/** True when `input` carries arguments besides the extracted target and the intent text. */
function hasHiddenInput(input: unknown, target: string): boolean {
  if (!input || typeof input !== "object") return false;
  return Object.entries(input as Record<string, unknown>).some(([key, value]) => {
    if (INTENT_KEYS.has(key) || value === undefined || value === null) return false;
    if (typeof value === "string") return value.trim() !== "" && value !== target;
    if (Array.isArray(value) && value.every((part) => typeof part === "string")) return value.join(" ") !== target;
    return true;
  });
}

function formatInput(input: unknown): string | null {
  if (!input || typeof input !== "object" || Object.keys(input).length === 0) return null;
  try {
    return JSON.stringify(input, null, 2) ?? null;
  } catch {
    return null;
  }
}

function patchSteps(patch: string): { steps: string[]; deletes: boolean } {
  const steps: string[] = [];
  let deletes = false;
  for (const match of patch.matchAll(/^\*\*\* (Add|Update|Delete) File: (.+)$/gm)) {
    const path = compactPath(match[2].trim());
    if (match[1] === "Delete") deletes = true;
    steps.push(match[1] === "Add" ? `Create ${path}` : match[1] === "Delete" ? `Delete ${path}` : `Edit ${path}`);
  }
  for (const match of patch.matchAll(/^\+\+\+ (?:b\/)?(.+)$/gm)) {
    const path = match[1].trim();
    if (path !== "/dev/null") steps.push(`Edit ${compactPath(path)}`);
  }
  return { steps, deletes };
}

/** Builds a scannable summary of a permission request: intent, warning, steps, cues, and raw target. */
export function summarizePermission(request: PermissionRequestLike): PermissionSummary {
  const family = toolFamily(request);
  const input = request.input;
  const detail = request.detail;
  const title = nonEmpty(request.title) ?? nonEmpty(request.name) ?? "Permission request";

  let steps: string[] = [];
  let cueKeys: ActionCueKey[] = [];
  let raw: string | null = null;
  let preview: string | null = null;

  if (family === "shell") {
    raw = field(detail, "command", "cmd") ?? field(input, "command", "cmd", "script");
    if (raw) {
      const shell = summarizeShellCommand(raw);
      steps = [...shell.steps];
      cueKeys = shell.cues.map((cue) => cue.key);
      preview = shell.preview;
    }
  } else if (family === "edit" || family === "write") {
    const patch = field(input, "patch", "input", "diff") ?? field(detail, "unifiedDiff");
    const path = field(detail, "filePath", "path") ?? field(input, "file_path", "filePath", "path", "notebook_path", "target_file");
    cueKeys = ["writes"];
    if (path) {
      raw = path;
      const edits = input && Array.isArray((input as Record<string, unknown>).edits) ? ((input as Record<string, unknown>).edits as unknown[]).length : 0;
      const verb = family === "write" ? "Write" : "Edit";
      steps = [edits > 1 ? `${verb} ${compactPath(path)} (${edits} changes)` : `${verb} ${compactPath(path)}`];
    } else if (patch) {
      raw = patch;
      const parsed = patchSteps(patch);
      steps = capSteps(parsed.steps);
      if (parsed.deletes) cueKeys = ["deletes", "writes"];
    }
  } else if (family === "web") {
    cueKeys = ["network"];
    const url = field(detail, "url") ?? field(input, "url", "uri");
    const query = field(detail, "query") ?? field(input, "query", "q", "search_term");
    if (url) {
      raw = url;
      steps = [`Fetch ${hostOf([url]) ?? clip(url, 60)}`];
    } else if (query) {
      raw = query;
      steps = [clip(`Search the web: ${oneLine(query)}`, STEP_LIMIT)];
    }
  } else if (family === "read") {
    raw =
      field(detail, "filePath", "query") ??
      field(input, "file_path", "filePath", "path", "pattern", "query", "url");
  } else if (family !== "question") {
    raw =
      field(detail, "command", "filePath", "url", "query") ??
      field(input, "command", "cmd", "file_path", "filePath", "path", "url", "pattern", "query");
  }
  if (!raw && family !== "question") {
    raw = formatInput(input);
  } else if (raw && family !== "shell" && family !== "question" && hasHiddenInput(input, raw)) {
    // Keep every argument inspectable; the extracted target stays as the short preview.
    preview = clip(oneLine(raw), PREVIEW_LIMIT);
    raw = formatInput(input) ?? raw;
  }

  const intent =
    nonEmpty(field(input, "description", "summary", "reason", "justification", "explanation")) ??
    nonEmpty(field(detail, "description", "reason")) ??
    (family === "question" ? nonEmpty(questionText(input)) : null);

  let requestNote = nonEmpty(request.description);
  if (requestNote && raw && sameText(requestNote, raw)) requestNote = null;
  if (requestNote && intent && sameText(requestNote, intent)) requestNote = null;
  if (requestNote && sameText(requestNote, title)) requestNote = null;
  const promoted = !intent && requestNote && !SAFETY_NOTE.test(requestNote) ? requestNote : null;

  const cwdFull = nonEmpty(field(detail, "cwd") ?? field(input, "cwd", "workdir", "working_directory", "workingDirectory"));

  const rawTarget = raw ? capRaw(raw.replace(/\s+$/, "")) : null;
  const targetPreview = rawTarget ? (preview ?? clip(oneLine(rawTarget), PREVIEW_LIMIT)) : null;
  // A single step that just repeats the command adds nothing over the preview.
  if (steps.length === 1 && targetPreview && sameText(steps[0], targetPreview)) steps = [];

  return {
    kindLabel: KIND_LABELS[family],
    title,
    intent: intent ?? promoted,
    warning: promoted ? null : requestNote,
    cwd: cwdFull ? compactPath(cwdFull, 48) : null,
    cwdFull,
    steps,
    cues: orderCues(cueKeys),
    rawTarget,
    targetPreview,
    isTargetTruncated: rawTarget !== null && targetPreview !== rawTarget,
  };
}
