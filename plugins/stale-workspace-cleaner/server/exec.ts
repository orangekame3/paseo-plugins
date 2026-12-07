/// <reference types="node" />
import { execFile } from "node:child_process";
import { describeError } from "./log";

const DEFAULT_MAX_BUFFER = 10 * 1024 * 1024;

export type CommandResult =
  | { ok: true; stdout: string }
  | {
      ok: false;
      /** First line of stderr, or the spawn error message. */
      message: string;
      /** Process exit code, or null when the process did not exit normally. */
      exitCode: number | null;
      /** True when the executable was not found. */
      notFound: boolean;
    };

export interface RunCommandOptions {
  cwd?: string;
  timeoutMs: number;
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
}

/** Runs one executable without a shell, so arguments can never inject commands. */
export function runCommand(
  file: string,
  args: readonly string[],
  options: RunCommandOptions,
): Promise<CommandResult> {
  return new Promise((resolve) => {
    if (options.signal?.aborted) {
      resolve({ ok: false, message: "aborted", exitCode: null, notFound: false });
      return;
    }
    execFile(
      file,
      [...args],
      {
        cwd: options.cwd,
        timeout: options.timeoutMs,
        maxBuffer: DEFAULT_MAX_BUFFER,
        encoding: "utf8",
        signal: options.signal,
        env: options.env ?? process.env,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (error) {
          const errno = error as NodeJS.ErrnoException & { code?: unknown };
          const detail = (typeof stderr === "string" ? stderr.trim() : "") || describeError(error);
          resolve({
            ok: false,
            message: detail.split("\n")[0] ?? detail,
            exitCode: typeof errno.code === "number" ? errno.code : null,
            notFound: errno.code === "ENOENT",
          });
          return;
        }
        resolve({ ok: true, stdout });
      },
    );
  });
}
