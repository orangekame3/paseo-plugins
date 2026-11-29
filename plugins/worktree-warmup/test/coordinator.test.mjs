import assert from "node:assert/strict";
import { describe, it } from "node:test";
import "./ts-resolve.mjs";

const { createWarmupCoordinator, CANCELLED_MESSAGE, SHUTDOWN_MESSAGE, SUPERSEDED_MESSAGE, CALLER_ABORTED_MESSAGE } = await import(
  "../server/coordinator.ts"
);
const { defaultSettings } = await import("../shared/settings.ts");

function deferred() {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
}

const execResult = (overrides = {}) => ({
  exitCode: 0,
  timedOut: false,
  aborted: false,
  output: "installed",
  droppedBytes: 0,
  spawnError: null,
  durationMs: 5,
  ...overrides,
});

/** An exec whose runs finish when the test says so, or when their signal aborts. */
function controllableExec() {
  const runs = [];
  const exec = ({ command, cwd, signal, timeoutMs }) => {
    const gate = deferred();
    const run = { command, cwd, signal, timeoutMs, finish: (result) => gate.resolve(execResult(result)) };
    runs.push(run);
    signal.addEventListener("abort", () => gate.resolve(execResult({ exitCode: null, aborted: true, output: "partial" })), {
      once: true,
    });
    return gate.promise;
  };
  return { exec, runs };
}

function setup({ exec = controllableExec().exec, copyFiles, files = new Set(["pnpm-lock.yaml"]) } = {}) {
  let ids = 0;
  const updates = [];
  const copies = [];
  const coordinator = createWarmupCoordinator({
    copyFiles:
      copyFiles ??
      (async (options) => {
        copies.push(options);
        return { copied: [{ path: ".env", bytes: 3 }], skipped: [{ path: ".npmrc", reason: "Already exists" }], errors: [], cancelled: false };
      }),
    exec,
    inspectRoot: async () => files,
    formatOutput: (raw, alreadyTruncated) => ({ text: raw.trim(), truncated: alreadyTruncated }),
    onUpdate: (record) => updates.push(record),
    newRunId: () => `run${++ids}`,
    log: () => {},
  });
  return { coordinator, updates, copies };
}

const settings = (patch = {}) => ({ ...defaultSettings(), ...patch });
const request = (patch = {}) => ({
  worktreePath: "/wt/feat",
  sourceCheckout: "/repo",
  branch: "feat",
  trigger: "hook",
  copy: true,
  setup: "settings",
  waitForSetup: false,
  settings: settings(),
  ...patch,
});

describe("warmup coordinator", () => {
  it("copies files and finishes ready when setup is off", async () => {
    const { coordinator, updates, copies } = setup();
    const result = await coordinator.start(request());
    assert.equal(result.started, true);
    assert.equal(result.record.status, "ready");
    assert.equal(result.record.setup, null);
    assert.deepEqual(result.record.copied, [{ path: ".env", bytes: 3 }]);
    assert.equal(copies[0].sourceCheckout, "/repo");
    assert.equal(copies[0].maxFileBytes, 1024 * 1024);
    assert.equal(copies[0].maxFiles, 50);
    assert.deepEqual(copies[0].excludePatterns, [".env.example", ".env.sample", ".env.template"]);
    assert.deepEqual(updates.map((update) => update.status), ["running", "ready"]);
    assert.equal(coordinator.isRunning({ path: "/wt/feat" }), false);
    assert.equal(coordinator.history({ path: "/wt/feat" }).length, 1);
  });

  it("runs the setup command detached and publishes its completion", async () => {
    const { exec, runs } = controllableExec();
    const { coordinator, updates } = setup({ exec });
    const result = await coordinator.start(request({ settings: settings({ setupCommandMode: "auto" }) }));
    assert.equal(result.record.status, "running");
    assert.equal(result.record.setup.status, "running");
    assert.equal(result.record.setup.command, "pnpm install --frozen-lockfile");
    assert.equal(runs[0].cwd, "/wt/feat");
    assert.equal(runs[0].timeoutMs, 180_000);
    assert.equal(coordinator.isRunning({ path: "/wt/feat" }), true);

    runs[0].finish({ exitCode: 0, output: "done\n" });
    await result.done;
    const record = coordinator.record({ path: "/wt/feat" });
    assert.equal(record.status, "ready");
    assert.equal(record.setup.status, "passed");
    assert.equal(record.setup.outputTail, "done");
    assert.equal(updates.at(-1).status, "ready");
    assert.equal(coordinator.isRunning({ path: "/wt/feat" }), false);
  });

  it("waits for setup when asked, and the caller signal stops it", async () => {
    const { exec, runs } = controllableExec();
    const { coordinator } = setup({ exec });
    const caller = new AbortController();
    const started = coordinator.start(
      request({ waitForSetup: true, signal: caller.signal, settings: settings({ setupCommandMode: "custom", customSetupCommand: "make" }) }),
    );
    await new Promise((r) => setImmediate(r));
    assert.equal(runs.length, 1);
    caller.abort();
    const result = await started;
    assert.equal(result.record.setup.status, "cancelled");
    assert.equal(result.record.setup.message, CALLER_ABORTED_MESSAGE);
    // Files were copied, so a cancelled setup leaves the run cancelled rather than failed.
    assert.equal(result.record.status, "cancelled");
  });

  it("a detached setup outlives the caller's signal", async () => {
    const { exec, runs } = controllableExec();
    const { coordinator } = setup({ exec });
    const caller = new AbortController();
    const result = await coordinator.start(request({ signal: caller.signal, settings: settings({ setupCommandMode: "auto" }) }));
    caller.abort();
    assert.equal(runs[0].signal.aborted, false);
    runs[0].finish({ exitCode: 0 });
    await result.done;
    assert.equal(coordinator.record({ path: "/wt/feat" }).setup.status, "passed");
  });

  it("reports failed and partial runs", async () => {
    const { exec, runs } = controllableExec();
    const { coordinator } = setup({ exec });
    const result = await coordinator.start(request({ settings: settings({ setupCommandMode: "auto" }) }));
    runs[0].finish({ exitCode: 1, output: "ERR_PNPM" });
    await result.done;
    assert.equal(coordinator.record({ path: "/wt/feat" }).status, "partial");

    const failing = setup({
      exec,
      copyFiles: async () => ({ copied: [], skipped: [], errors: [{ path: ".env", message: "EACCES" }], cancelled: false }),
    });
    const failed = await failing.coordinator.start(request({ settings: settings() }));
    assert.equal(failed.record.status, "failed");
  });

  it("a new run supersedes the one in flight and waits for it to stop", async () => {
    const { exec, runs } = controllableExec();
    const { coordinator } = setup({ exec });
    const first = await coordinator.start(request({ settings: settings({ setupCommandMode: "auto" }) }));
    const second = await coordinator.start(request({ trigger: "manual", setup: "skip" }));
    await first.done;
    assert.equal(runs[0].signal.aborted, true);
    assert.equal(second.started, true);
    assert.equal(second.record.trigger, "manual");
    assert.equal(second.record.status, "ready");
    const history = coordinator.history({ path: "/wt/feat" });
    assert.equal(history.length, 2);
    assert.equal(history[1].setupStatus, "cancelled");
    assert.equal(history[0].runId, second.record.runId);
  });

  it("records why a superseded setup stopped", async () => {
    const { exec } = controllableExec();
    const { coordinator, updates } = setup({ exec });
    const first = await coordinator.start(request({ settings: settings({ setupCommandMode: "auto" }) }));
    await coordinator.start(request({ setup: "skip" }));
    await first.done;
    const finalFirst = updates.filter((update) => update.runId === first.record.runId).at(-1);
    assert.equal(finalFirst.setup.status, "cancelled");
    assert.equal(finalFirst.setup.message, SUPERSEDED_MESSAGE);
    assert.notEqual(finalFirst.finishedAt, null);
  });

  it("concurrent starts leave exactly one winner", async () => {
    const { exec } = controllableExec();
    const { coordinator } = setup({ exec });
    await coordinator.start(request({ settings: settings({ setupCommandMode: "auto" }) }));
    const [a, b] = await Promise.all([coordinator.start(request({ setup: "skip" })), coordinator.start(request({ setup: "skip" }))]);
    assert.equal(a.started, false);
    assert.equal(a.reason, SUPERSEDED_MESSAGE);
    assert.equal(b.started, true);
  });

  it("cancel stops the setup command", async () => {
    const { exec, runs } = controllableExec();
    const { coordinator } = setup({ exec });
    coordinator.link("ws1", "/wt/feat");
    const result = await coordinator.start(request({ settings: settings({ setupCommandMode: "auto" }) }));
    assert.equal(coordinator.cancel({ workspaceId: "ws1" }), true);
    await result.done;
    assert.equal(runs[0].signal.aborted, true);
    const record = coordinator.record({ workspaceId: "ws1" });
    assert.equal(record.setup.status, "cancelled");
    assert.equal(record.setup.message, CANCELLED_MESSAGE);
    assert.equal(coordinator.cancel({ workspaceId: "ws1" }), false);
  });

  it("links workspaces created before or after the worktree hook", async () => {
    const { coordinator, updates } = setup();
    // Workspace first.
    coordinator.link("early", "/wt/a/");
    const a = await coordinator.start(request({ worktreePath: "/wt/a" }));
    assert.equal(a.record.workspaceId, "early");
    // Hook first.
    await coordinator.start(request({ worktreePath: "/wt/b" }));
    const before = updates.length;
    const linked = coordinator.link("late", "/wt/b");
    assert.equal(linked.workspaceId, "late");
    assert.equal(updates.length, before + 1);
    assert.deepEqual(Object.keys(coordinator.summaries()).sort(), ["early", "late"]);
    assert.equal(coordinator.summaries().late.copiedCount, 1);
    assert.equal(coordinator.link("none", "/wt/unknown"), null);
  });

  it("force runs detection when the mode is off, and notes when nothing is found", async () => {
    const { exec, runs } = controllableExec();
    const { coordinator } = setup({ exec });
    const forced = await coordinator.start(request({ setup: "force" }));
    assert.equal(forced.record.setup.command, "pnpm install --frozen-lockfile");
    runs[0].finish({});
    await forced.done;

    const empty = setup({ exec, files: new Set() });
    const none = await empty.coordinator.start(request({ setup: "force", copy: false }));
    assert.equal(none.record.setup, null);
    assert.match(none.record.message, /No setup command/);
  });

  it("notes a missing source checkout instead of copying", async () => {
    const { coordinator, copies } = setup();
    const result = await coordinator.start(request({ sourceCheckout: null }));
    assert.equal(copies.length, 0);
    assert.match(result.record.message, /No source checkout/);
    assert.equal(result.record.status, "ready");
  });

  it("caps reported entries", async () => {
    const skipped = Array.from({ length: 130 }, (_, index) => ({ path: `f${index}`, reason: "Excluded by pattern" }));
    const { coordinator } = setup({ copyFiles: async () => ({ copied: [], skipped, errors: [], cancelled: false }) });
    const result = await coordinator.start(request());
    assert.equal(result.record.skipped.length, 100);
    assert.equal(result.record.omittedEntries, 30);
  });

  it("dispose stops runs, waits for them, and refuses new ones", async () => {
    const { exec, runs } = controllableExec();
    const { coordinator } = setup({ exec });
    await coordinator.start(request({ settings: settings({ setupCommandMode: "auto" }) }));
    await coordinator.dispose();
    assert.equal(runs[0].signal.aborted, true);
    const record = coordinator.record({ path: "/wt/feat" });
    assert.equal(record.setup.message, SHUTDOWN_MESSAGE);
    assert.notEqual(record.finishedAt, null);
    const after = await coordinator.start(request());
    assert.equal(after.started, false);
  });

  it("treats exec failures as errors and timeouts as timed out", async () => {
    const throwing = setup({
      exec: async () => {
        throw new Error("spawn bash ENOENT");
      },
    });
    const a = await throwing.coordinator.start(request({ copy: false, settings: settings({ setupCommandMode: "auto" }) }));
    await a.done;
    const ra = throwing.coordinator.record({ path: "/wt/feat" });
    assert.equal(ra.setup.status, "error");
    assert.equal(ra.status, "failed");

    const slow = setup({ exec: async () => execResult({ exitCode: null, timedOut: true }) });
    const b = await slow.coordinator.start(request({ settings: settings({ setupCommandMode: "auto", timeoutSeconds: 5 }) }));
    await b.done;
    const rb = slow.coordinator.record({ path: "/wt/feat" });
    assert.equal(rb.setup.status, "timed_out");
    assert.match(rb.setup.message, /5 seconds/);
    assert.equal(rb.status, "partial");
  });
});
