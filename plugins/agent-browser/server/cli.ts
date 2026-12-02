import { execCommand } from "@getpaseo/plugin/server";
import { constants } from "node:fs";
import { access, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, join, resolve } from "node:path";

export const BINARY_NAME = "agent-browser";
export const VERSION_TIMEOUT_MS = 5_000;
export const CLOSE_TIMEOUT_MS = 10_000;

export type Exec = (command: string, args: string[], options: { timeout: number }) => Promise<{ stdout: string; stderr: string }>;

/** `execCommand` runs without a shell, so arguments are never reparsed. */
export const defaultExec: Exec = (command, args, options) => execCommand(command, args, { timeout: options.timeout });

/** Directories searched for the binary: `PATH` first, then common install locations the daemon's PATH may lack. */
export function candidateDirectories(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string[] {
  const fromPath = (env.PATH ?? "").split(delimiter).filter((dir) => dir.length > 0);
  const extras = ["/opt/homebrew/bin", "/usr/local/bin", join(home, ".local", "bin")];
  return [...new Set([...fromPath, ...extras])];
}

async function isExecutableFile(path: string): Promise<boolean> {
  try {
    const info = await stat(path);
    if (!info.isFile()) return false;
    await access(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/** Absolute path of the first executable `agent-browser`, or null. */
export async function resolveBinary(directories: string[] = candidateDirectories()): Promise<string | null> {
  for (const dir of directories) {
    // Absolute, so a relative PATH entry never yields a path that breaks from another cwd.
    const candidate = resolve(dir, BINARY_NAME);
    if (await isExecutableFile(candidate)) return candidate;
  }
  return null;
}

/** Version line from `agent-browser --version`, or null when it fails. */
export async function readVersion(binaryPath: string, exec: Exec = defaultExec): Promise<string | null> {
  try {
    const { stdout, stderr } = await exec(binaryPath, ["--version"], { timeout: VERSION_TIMEOUT_MS });
    const line = `${stdout}\n${stderr}`.split("\n").map((part) => part.trim()).find((part) => part.length > 0);
    return line ?? null;
  } catch {
    return null;
  }
}
