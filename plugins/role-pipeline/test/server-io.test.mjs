import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readGitContext, runGit } from "../server/git-context.ts";
import { streamDisplaySettings } from "../server/settings-stream.ts";

const tick = () => new Promise((resolve) => setImmediate(resolve));

describe("readGitContext", () => {
  it("collects branch, status, and shortstat", async () => {
    const calls = [];
    const git = async (args) => {
      calls.push(args.join(" "));
      if (args[0] === "rev-parse") return { ok: true, stdout: "feat/x\n" };
      if (args[0] === "status") return { ok: true, stdout: " M a.ts\n?? b.ts\n" };
      return { ok: true, stdout: " 1 file changed, 2 insertions(+)\n" };
    };
    const context = await readGitContext("/repo", git);
    assert.deepEqual(context, {
      available: true,
      branch: "feat/x",
      statusLines: [" M a.ts", "?? b.ts"],
      totalChanged: 2,
      shortstat: "1 file changed, 2 insertions(+)",
    });
    assert.ok(calls.includes("diff HEAD --shortstat"));
  });

  it("falls back to --cached when HEAD is missing", async () => {
    const git = async (args) => {
      if (args[0] === "rev-parse") return { ok: false, stdout: "" };
      if (args[0] === "status") return { ok: true, stdout: "A  new.ts\n" };
      if (args.includes("--cached")) return { ok: true, stdout: " 1 file changed\n" };
      return { ok: false, stdout: "" };
    };
    const context = await readGitContext("/repo", git);
    assert.equal(context.shortstat, "1 file changed");
    assert.equal(context.branch, null);
  });

  it("reports unavailable outside a repository or without a directory", async () => {
    assert.equal((await readGitContext(null)).available, false);
    const git = async () => ({ ok: false, stdout: "" });
    assert.equal((await readGitContext("/tmp", git)).available, false);
  });

  it("runs real git with a timeout and never throws", async () => {
    const result = await runGit(["--version"], process.cwd());
    assert.equal(typeof result.ok, "boolean");
    const missing = await runGit(["status"], "/definitely/not/a/dir");
    assert.equal(missing.ok, false);
  });
});

describe("streamDisplaySettings", () => {
  const values = (overrides = {}) => ({ showComposerPill: true, showWorkspaceBadges: true, autoOpenPanel: true, ...overrides });

  function source(initial) {
    const listeners = new Set();
    let unsubscribed = 0;
    return {
      read: async () => initial,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => {
          unsubscribed += 1;
          listeners.delete(listener);
        };
      },
      emit: (state) => listeners.forEach((listener) => listener(state)),
      get unsubscribed() {
        return unsubscribed;
      },
    };
  }

  it("pushes the current value, changes, and the fallback for invalid settings", async () => {
    const src = source({ status: "ready", revision: "1", values: values({ maxFixRounds: 2, autoOpenPanel: false }) });
    const pushed = [];
    const controller = new AbortController();
    const fallback = values();
    streamDisplaySettings(src, fallback, async (event) => void pushed.push(event), controller.signal, () => {});
    await tick();
    assert.deepEqual(pushed, [values({ autoOpenPanel: false })]);
    src.emit({ status: "ready", revision: "2", values: values({ autoOpenPanel: false }) });
    assert.equal(pushed.length, 1, "identical events are pushed once");
    src.emit({ status: "ready", revision: "3", values: values({ showComposerPill: false }) });
    src.emit({ status: "invalid", revision: "4", error: "bad" });
    assert.deepEqual(pushed.slice(1), [values({ showComposerPill: false }), fallback]);
    controller.abort();
    await tick();
    assert.equal(src.unsubscribed, 1);
    src.emit({ status: "ready", revision: "5", values: values({ showWorkspaceBadges: false }) });
    assert.equal(pushed.length, 3);
  });
});
