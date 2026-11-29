import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { runShellCommand, TailBuffer } from "../server/exec.ts";

const posix = process.platform !== "win32";
const cwd = mkdtempSync(join(tmpdir(), "worktree-warmup-exec-"));
after(() => rmSync(cwd, { recursive: true, force: true }));

describe("TailBuffer", () => {
  it("keeps the last bytes and counts dropped bytes", () => {
    const buffer = new TailBuffer(10);
    buffer.push(Buffer.from("0123456789"));
    buffer.push(Buffer.from("abcde"));
    assert.equal(buffer.toString(), "56789abcde");
    assert.equal(buffer.dropped, 5);
    buffer.push(Buffer.from("ABCDEFGHIJKLMNOP"));
    assert.equal(buffer.toString(), "GHIJKLMNOP");
    assert.equal(buffer.dropped, 21);
    assert.equal(buffer.byteLength, 10);
  });
});

describe("runShellCommand", { skip: !posix && "POSIX shell tests" }, () => {
  it("captures combined output and the exit code", async () => {
    const result = await runShellCommand({ command: "echo out; echo err 1>&2; exit 3", cwd, timeoutMs: 10_000 });
    assert.equal(result.exitCode, 3);
    assert.equal(result.timedOut, false);
    assert.equal(result.aborted, false);
    assert.match(result.output, /out/);
    assert.match(result.output, /err/);
  });

  it("runs in the given working directory", async () => {
    const result = await runShellCommand({ command: "pwd", cwd, timeoutMs: 10_000 });
    assert.equal(result.exitCode, 0);
    assert.ok(result.output.trim().endsWith(cwd.split("/").pop()));
  });

  it("bounds output held in memory", async () => {
    const result = await runShellCommand({
      command: "i=0; while [ $i -lt 5000 ]; do echo line-$i; i=$((i+1)); done",
      cwd,
      timeoutMs: 20_000,
      maxBufferBytes: 1024,
    });
    assert.equal(result.exitCode, 0);
    assert.ok(Buffer.byteLength(result.output) <= 1024);
    assert.ok(result.droppedBytes > 0);
    assert.match(result.output, /line-4999\n$/);
  });

  it("kills the whole process group on timeout", async () => {
    const started = Date.now();
    // The background sleep would keep the pipes open if only the shell were killed.
    const result = await runShellCommand({ command: "sleep 30 & sleep 30; echo never", cwd, timeoutMs: 300 });
    assert.equal(result.timedOut, true);
    assert.equal(result.exitCode, null);
    assert.ok(Date.now() - started < 5000, "returned promptly");
    assert.doesNotMatch(result.output, /never/);
  });

  it("escalates to SIGKILL when SIGTERM is ignored", async () => {
    const started = Date.now();
    const result = await runShellCommand({
      command: "trap '' TERM; while true; do sleep 0.1; done",
      cwd,
      timeoutMs: 200,
      killGraceMs: 300,
    });
    assert.equal(result.timedOut, true);
    assert.equal(result.signal, "SIGKILL");
    assert.ok(Date.now() - started < 5000);
  });

  it("kills a redirected descendant that ignores SIGTERM before resolving (review #1)", async () => {
    // The descendant holds no pipes, so the shell's close event alone would not wait for it.
    for (const trigger of ["timeout", "abort"]) {
      const controller = new AbortController();
      if (trigger === "abort") setTimeout(() => controller.abort(), 300);
      const result = await runShellCommand({
        command: "(trap '' TERM; sleep 20) >/dev/null 2>&1 & echo $!; wait",
        cwd,
        timeoutMs: trigger === "timeout" ? 300 : 30_000,
        killGraceMs: 300,
        signal: controller.signal,
      });
      const pid = Number(result.output.trim().split("\n")[0]);
      assert.ok(Number.isInteger(pid) && pid > 0, `descendant pid from ${JSON.stringify(result.output)}`);
      assert.equal(trigger === "timeout" ? result.timedOut : result.aborted, true, trigger);
      assert.throws(() => process.kill(pid, 0), { code: "ESRCH" }, `${trigger}: descendant ${pid} still alive`);
    }
  });

  it("stops a redirected background child left behind by a successful command", async () => {
    const result = await runShellCommand({
      command: "sleep 20 >/dev/null 2>&1 & echo $!",
      cwd,
      timeoutMs: 30_000,
      killGraceMs: 300,
    });
    const pid = Number(result.output.trim());
    assert.ok(Number.isInteger(pid) && pid > 0, `child pid from ${JSON.stringify(result.output)}`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.timedOut, false);
    assert.equal(result.aborted, false);
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" }, `child ${pid} still alive`);
  });

  it("stops a leftover child that ignores SIGTERM, keeping the exit code", async () => {
    const result = await runShellCommand({
      command: "(trap '' TERM; sleep 20) >/dev/null 2>&1 & echo $!; exit 4",
      cwd,
      timeoutMs: 30_000,
      killGraceMs: 300,
    });
    const pid = Number(result.output.trim());
    assert.equal(result.exitCode, 4);
    assert.equal(result.timedOut, false);
    assert.throws(() => process.kill(pid, 0), { code: "ESRCH" }, `child ${pid} still alive`);
  });

  it("stops when the signal aborts", async () => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 200);
    const result = await runShellCommand({ command: "sleep 30", cwd, timeoutMs: 30_000, signal: controller.signal });
    assert.equal(result.aborted, true);
    assert.equal(result.timedOut, false);
  });

  it("does not start when already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const result = await runShellCommand({ command: "echo hi", cwd, timeoutMs: 1000, signal: controller.signal });
    assert.equal(result.aborted, true);
    assert.equal(result.output, "");
  });

  it("reports a missing working directory as a spawn error", async () => {
    const result = await runShellCommand({ command: "echo hi", cwd: join(cwd, "missing"), timeoutMs: 1000 });
    assert.ok(result.spawnError);
  });
});
