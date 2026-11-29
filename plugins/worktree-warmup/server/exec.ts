// Runs one shell command with bounded output, a timeout, and process-group cleanup.
// Imports only Node built-ins so the test runner can load it directly.
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";

export interface ShellRunOptions {
  command: string;
  cwd: string;
  timeoutMs: number;
  /** Aborting kills the command. */
  signal?: AbortSignal;
  /** Bytes of combined output kept in memory. Older output is dropped first. */
  maxBufferBytes?: number;
  /** Time between SIGTERM and SIGKILL. */
  killGraceMs?: number;
  env?: NodeJS.ProcessEnv;
}

export interface ShellRunResult {
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  aborted: boolean;
  /** Combined stdout and stderr, at most `maxBufferBytes`. */
  output: string;
  /** Bytes dropped from the start of the output. */
  droppedBytes: number;
  /** Set when the shell could not be started. */
  spawnError: string | null;
  durationMs: number;
}

export const DEFAULT_MAX_BUFFER_BYTES = 64 * 1024;
const DEFAULT_KILL_GRACE_MS = 3000;
/** How long to wait for stdio to close after the shell exits before giving up on it. */
const CLOSE_AFTER_EXIT_MS = 2000;

/** Keeps the last `maxBytes` bytes written to it. */
export class TailBuffer {
  private chunks: Buffer[] = [];
  private size = 0;
  private readonly maxBytes: number;
  dropped = 0;

  constructor(maxBytes: number) {
    this.maxBytes = maxBytes;
  }

  push(chunk: Buffer): void {
    if (this.maxBytes <= 0) {
      this.dropped += chunk.length;
      return;
    }
    if (chunk.length >= this.maxBytes) {
      this.dropped += this.size + (chunk.length - this.maxBytes);
      this.chunks = [chunk.subarray(chunk.length - this.maxBytes)];
      this.size = this.maxBytes;
      return;
    }
    this.chunks.push(chunk);
    this.size += chunk.length;
    while (this.size > this.maxBytes) {
      const head = this.chunks[0];
      const excess = this.size - this.maxBytes;
      if (head.length <= excess) {
        this.chunks.shift();
        this.size -= head.length;
        this.dropped += head.length;
      } else {
        this.chunks[0] = head.subarray(excess);
        this.size -= excess;
        this.dropped += excess;
      }
    }
  }

  get byteLength(): number {
    return this.size;
  }

  toString(): string {
    return Buffer.concat(this.chunks).toString("utf8");
  }
}

function shellInvocation(command: string): { file: string; args: string[]; verbatim: boolean } {
  if (process.platform === "win32") {
    return { file: process.env.ComSpec || "cmd.exe", args: ["/d", "/s", "/c", `"${command}"`], verbatim: true };
  }
  const file = existsSync("/bin/bash") ? "/bin/bash" : "/bin/sh";
  return { file, args: ["-c", command], verbatim: false };
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const GROUP_POLL_MS = 50;
/** Upper bound on waiting for the group to vanish after SIGKILL. */
const KILL_CONFIRM_MS = 2000;

/** Sends `signal` to the child's whole process group (POSIX) or tree (Windows). */
function signalGroup(child: ChildProcess, signal: NodeJS.Signals): Promise<void> {
  const pid = child.pid;
  if (pid === undefined) return Promise.resolve();
  if (process.platform === "win32") {
    // taskkill stops the whole tree and is always forceful; wait for it to finish.
    return new Promise((resolve) => {
      const killer = spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
      killer.on("error", () => resolve());
      killer.on("close", () => resolve());
    });
  }
  try {
    // Negative pid targets the process group created by `detached: true`.
    process.kill(-pid, signal);
  } catch {
    try {
      child.kill(signal);
    } catch {
      // Already gone.
    }
  }
  return Promise.resolve();
}

/** True while any member of the child's process group exists. Always false on Windows. */
export function processGroupAlive(pid: number | undefined): boolean {
  if (pid === undefined || process.platform === "win32") return false;
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    // EPERM means the group exists but belongs to someone else; treat it as alive.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

async function waitForGroupExit(pid: number | undefined, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (processGroupAlive(pid)) {
    if (Date.now() >= deadline) return false;
    await sleep(GROUP_POLL_MS);
  }
  return true;
}

/**
 * SIGTERM to the group, then SIGKILL to whatever is left after `graceMs`. Resolves once the group
 * is gone (or the SIGKILL confirmation window passes). Descendants that ignore SIGTERM and do not
 * hold the output pipes are still killed, because this watches the group rather than the shell.
 */
async function terminateGroup(child: ChildProcess, graceMs: number): Promise<void> {
  await signalGroup(child, "SIGTERM");
  if (process.platform === "win32") return;
  if (await waitForGroupExit(child.pid, graceMs)) return;
  await signalGroup(child, "SIGKILL");
  await waitForGroupExit(child.pid, KILL_CONFIRM_MS);
}

export function runShellCommand(options: ShellRunOptions): Promise<ShellRunResult> {
  const started = Date.now();
  const buffer = new TailBuffer(options.maxBufferBytes ?? DEFAULT_MAX_BUFFER_BYTES);
  const grace = options.killGraceMs ?? DEFAULT_KILL_GRACE_MS;

  return new Promise<ShellRunResult>((resolve) => {
    let settled = false;
    let timedOut = false;
    let aborted = false;
    let exited = false;
    let exitCode: number | null = null;
    let exitSignal: string | null = null;
    let terminating: Promise<void> | null = null;
    let child: ChildProcess | null = null;
    const timers: ReturnType<typeof setTimeout>[] = [];

    const cleanup = () => {
      for (const timer of timers) clearTimeout(timer);
      options.signal?.removeEventListener("abort", onAbort);
      if (child) {
        // Release our ends of the pipes even if a stray descendant still holds the other ends.
        child.stdout?.removeAllListeners("data");
        child.stderr?.removeAllListeners("data");
        child.stdout?.destroy();
        child.stderr?.destroy();
        child.removeAllListeners();
        // A late error with no listener would crash the plugin process.
        child.on("error", () => {});
      }
    };

    const finish = (spawnError: string | null) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({
        exitCode,
        signal: exitSignal,
        timedOut,
        aborted,
        output: buffer.toString(),
        droppedBytes: buffer.dropped,
        spawnError,
        durationMs: Date.now() - started,
      });
    };

    /** Finishes only after any termination in progress has confirmed the group is gone. */
    let finishing = false;
    const settle = (spawnError: string | null) => {
      if (settled || finishing) return;
      finishing = true;
      if (!terminating) return finish(spawnError);
      void terminating.then(
        () => finish(spawnError),
        () => finish(spawnError),
      );
    };

    function onAbort() {
      if (settled || aborted || timedOut || exited) return;
      aborted = true;
      stop();
    }

    if (options.signal?.aborted) {
      aborted = true;
      finish(null);
      return;
    }

    const shell = shellInvocation(options.command);
    try {
      child = spawn(shell.file, shell.args, {
        cwd: options.cwd,
        env: { ...process.env, NO_COLOR: "1", FORCE_COLOR: "0", ...options.env },
        stdio: ["ignore", "pipe", "pipe"],
        detached: process.platform !== "win32",
        windowsHide: true,
        windowsVerbatimArguments: shell.verbatim,
      });
    } catch (error) {
      finish(error instanceof Error ? error.message : String(error));
      return;
    }
    const proc = child;

    function stop() {
      terminating ??= terminateGroup(proc, grace);
    }

    options.signal?.addEventListener("abort", onAbort, { once: true });

    const timeout = setTimeout(() => {
      if (settled || aborted || exited) return;
      timedOut = true;
      stop();
    }, Math.max(1, options.timeoutMs));
    timers.push(timeout);

    proc.stdout?.on("data", (chunk: Buffer) => buffer.push(chunk));
    proc.stderr?.on("data", (chunk: Buffer) => buffer.push(chunk));
    proc.on("error", (error) => settle(error.message));
    proc.on("exit", (code, signal) => {
      exited = true;
      exitCode = code;
      exitSignal = signal;
      clearTimeout(timeout);
      // A background descendant can hold the pipes open after the shell exits. Do not wait on it
      // forever, and do not leave it running either.
      const fallback = setTimeout(() => {
        if (processGroupAlive(proc.pid)) stop();
        settle(null);
      }, CLOSE_AFTER_EXIT_MS);
      fallback.unref?.();
      timers.push(fallback);
    });
    proc.on("close", (code, signal) => {
      exitCode = code ?? exitCode;
      exitSignal = signal ?? exitSignal;
      // A background descendant that redirected its output does not keep the pipes open, so the
      // shell can close cleanly while it lives on. Stop the rest of the group before resolving.
      // The shell's own exit code is kept, and this is not reported as a timeout or abort.
      if (processGroupAlive(proc.pid)) stop();
      settle(null);
    });
  });
}
