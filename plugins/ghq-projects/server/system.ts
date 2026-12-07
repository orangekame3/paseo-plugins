// System access behind a small injectable surface, so the server logic runs under `node --test`.
import { execCommand } from "@getpaseo/plugin/server";
import { accessSync, constants, realpathSync, statSync } from "node:fs";
import { homedir, userInfo } from "node:os";
import path from "node:path";

export interface ExecResult {
  stdout: string;
  stderr: string;
}

export interface ExecOptions {
  env?: Record<string, string | undefined>;
  timeout?: number;
  cwd?: string;
}

export type ExecFn = (command: string, args: string[], options: ExecOptions) => Promise<ExecResult>;

export interface SystemDeps {
  exec: ExecFn;
  /** A regular file the current user may execute. */
  isExecutable(filePath: string): boolean;
  isDirectory(dirPath: string): boolean;
  /** Canonical path, or null when it cannot be resolved. */
  realpath(filePath: string): string | null;
  env: Record<string, string | undefined>;
  homedir: string;
  username: string;
  platform: NodeJS.Platform;
  now(): number;
}

function safeUsername(): string {
  try {
    return userInfo().username;
  } catch {
    return process.env.USER ?? process.env.USERNAME ?? "";
  }
}

export function createSystemDeps(): SystemDeps {
  const platform = process.platform;
  return {
    exec: async (command, args, options) => {
      const result = await execCommand(command, args, {
        env: options.env as NodeJS.ProcessEnv | undefined,
        timeout: options.timeout,
        cwd: options.cwd,
        encoding: "utf8",
        maxBuffer: 32 * 1024 * 1024,
      });
      return { stdout: String(result.stdout ?? ""), stderr: String(result.stderr ?? "") };
    },
    isExecutable(filePath) {
      try {
        if (!statSync(filePath).isFile()) return false;
        if (platform === "win32") return true;
        accessSync(filePath, constants.X_OK);
        return true;
      } catch {
        return false;
      }
    },
    isDirectory(dirPath) {
      try {
        return statSync(dirPath).isDirectory();
      } catch {
        return false;
      }
    },
    realpath(filePath) {
      try {
        return realpathSync(filePath);
      } catch {
        return null;
      }
    },
    env: process.env,
    homedir: homedir(),
    username: safeUsername(),
    platform,
    now: () => Date.now(),
  };
}

export function pathApi(platform: NodeJS.Platform): typeof path.posix {
  return platform === "win32" ? path.win32 : path.posix;
}

/** Expands a leading `~` to the home directory. */
export function expandHome(value: string, home: string, platform: NodeJS.Platform): string {
  const trimmed = value.trim();
  if (trimmed === "~") return home;
  if (trimmed.startsWith("~/") || (platform === "win32" && trimmed.startsWith("~\\"))) {
    return pathApi(platform).join(home, trimmed.slice(2));
  }
  return trimmed;
}

/** Directories listed in PATH, in order, without empties. */
export function pathEntries(env: Record<string, string | undefined>, platform: NodeJS.Platform): string[] {
  const raw = env.PATH ?? env.Path ?? env.path ?? "";
  const delimiter = platform === "win32" ? ";" : ":";
  return raw
    .split(delimiter)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

/** File names to try for a command: Windows adds its executable extensions. */
export function executableNames(name: string, platform: NodeJS.Platform): string[] {
  return platform === "win32" ? [`${name}.exe`, `${name}.cmd`, `${name}.bat`, name] : [name];
}

export interface ExecutableLookup {
  path: string | null;
  /** Every candidate checked, in order, for error messages and tests. */
  searched: string[];
}

/** Finds `name` on PATH, then in the fallback locations (full file paths). */
export function findExecutable(
  name: string,
  fallbacks: readonly string[],
  deps: Pick<SystemDeps, "env" | "platform" | "isExecutable">,
): ExecutableLookup {
  const p = pathApi(deps.platform);
  const searched: string[] = [];
  const seen = new Set<string>();
  const tryPath = (candidate: string): boolean => {
    if (seen.has(candidate)) return false;
    seen.add(candidate);
    searched.push(candidate);
    return deps.isExecutable(candidate);
  };
  for (const dir of pathEntries(deps.env, deps.platform)) {
    for (const file of executableNames(name, deps.platform)) {
      const candidate = p.join(dir, file);
      if (tryPath(candidate)) return { path: candidate, searched };
    }
  }
  for (const candidate of fallbacks) {
    if (tryPath(candidate)) return { path: candidate, searched };
  }
  return { path: null, searched };
}

/**
 * The environment for a child CLI: the binary's own directory and common tool directories are
 * appended to PATH, because the daemon may start with a minimal PATH (ghq needs `git`). HOME is
 * filled in when missing: ghq and git read it to find their configuration.
 */
export function childEnv(
  binary: string,
  deps: Pick<SystemDeps, "env" | "platform" | "homedir" | "username">,
): Record<string, string | undefined> {
  const p = pathApi(deps.platform);
  const delimiter = deps.platform === "win32" ? ";" : ":";
  const extra =
    deps.platform === "win32"
      ? []
      : [
          deps.username ? `/etc/profiles/per-user/${deps.username}/bin` : "",
          p.join(deps.homedir, ".nix-profile/bin"),
          "/run/current-system/sw/bin",
          "/opt/homebrew/bin",
          "/usr/local/bin",
          "/usr/bin",
          "/bin",
        ];
  const entries = [p.dirname(binary), ...pathEntries(deps.env, deps.platform), ...extra].filter(
    (entry) => entry.length > 0,
  );
  const unique = [...new Set(entries)];
  const env: Record<string, string | undefined> = { ...deps.env };
  const key = deps.platform === "win32" && env.PATH === undefined && env.Path !== undefined ? "Path" : "PATH";
  env[key] = unique.join(delimiter);
  if (deps.platform !== "win32" && !env.HOME && deps.homedir) env.HOME = deps.homedir;
  if (deps.platform === "win32" && !env.USERPROFILE && deps.homedir) env.USERPROFILE = deps.homedir;
  // Plain output: no color codes in parsed stdout or in error messages.
  env.NO_COLOR = "1";
  return env;
}

/** A short, single-line message for a failed child process. */
export function describeExecError(error: unknown, label: string, timeoutMs?: number): string {
  if (error && typeof error === "object") {
    const record = error as { stderr?: unknown; message?: unknown; killed?: unknown; signal?: unknown; code?: unknown };
    if (record.killed === true || record.signal === "SIGTERM") {
      return timeoutMs ? `${label} timed out after ${Math.round(timeoutMs / 1000)}s` : `${label} was stopped`;
    }
    if (record.code === "ENOENT") return `${label}: executable not found`;
    const stderr = typeof record.stderr === "string" ? record.stderr.trim() : "";
    if (stderr) return `${label} failed: ${firstLines(stderr)}`;
    if (typeof record.message === "string" && record.message) return `${label} failed: ${firstLines(record.message)}`;
  }
  return `${label} failed: ${firstLines(String(error))}`;
}

/** Removes ANSI color and cursor escape sequences. */
export function stripAnsi(text: string): string {
  return text.replace(/\u001b\[[0-9;?]*[ -\/]*[@-~]/g, "");
}

function firstLines(text: string): string {
  const lines = stripAnsi(text).split(/\r?\n/).filter((line) => line.trim().length > 0).slice(0, 3);
  const joined = lines.join(" ").trim();
  return joined.length > 300 ? `${joined.slice(0, 297)}...` : joined;
}
