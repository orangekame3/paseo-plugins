import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createVerifyCoordinator, finalStatusFor, SHUTDOWN_MESSAGE, SUPERSEDED_MESSAGE } from "../server/coordinator.ts";

function deferred() {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
}

const okResult = (overrides = {}) => ({
  exitCode: 0,
  timedOut: false,
  aborted: false,
  output: "ok",
  droppedBytes: 0,
  spawnError: null,
  durationMs: 5,
  ...overrides,
});

/** An exec whose runs finish when the test says so, or when their signal aborts. */
function controllableExec() {
  const runs = [];
  const exec = ({ command, signal }) => {
    const gate = deferred();
    const run = { command, signal, finish: (result) => gate.resolve(result) };
    runs.push(run);
    signal.addEventListener("abort", () => gate.resolve(okResult({ exitCode: null, aborted: true, output: "partial" })), {
      once: true,
    });
    return gate.promise;
  };
  return { exec, runs };
}

function setup(execImpl) {
  let ids = 0;
  const coordinator = createVerifyCoordinator({
    exec: execImpl,
    diffSummary: async () => "1 file changed, 1 insertion(+)",
    formatOutput: (raw, alreadyTruncated) => ({ text: raw.trim(), truncated: alreadyTruncated }),
    newRunId: () => `run${++ids}`,
    log: () => {},
  });
  return coordinator;
}

function recordingSink() {
  const cards = [];
  const metadata = [];
  return {
    cards,
    metadata,
    sink: {
      appendCard: async (runId, card) => void cards.push({ runId, ...card }),
      writeMetadata: async (status) => void metadata.push(status),
    },
  };
}

const request = (sink, overrides = {}) => ({
  workspaceId: "ws1",
  agentId: "agent1",
  trigger: "manual",
  timeoutMs: 1000,
  sink,
  plan: async () => ({ kind: "run", command: "npm test", commandSource: "detected", cwd: "/repo" }),
  ...overrides,
});

describe("finalStatusFor", () => {
  it("maps exec results to statuses", () => {
    assert.equal(finalStatusFor(okResult()), "passed");
    assert.equal(finalStatusFor(okResult({ exitCode: 1 })), "failed");
    assert.equal(finalStatusFor(okResult({ exitCode: null, timedOut: true })), "timed_out");
    assert.equal(finalStatusFor(okResult({ exitCode: null, aborted: true })), "error");
    assert.equal(finalStatusFor(okResult({ spawnError: "ENOENT" })), "error");
  });
});

describe("verify coordinator", () => {
  it("appends a running card, then replaces it with the final card under the same run id", async () => {
    const { exec, runs } = controllableExec();
    const coordinator = setup(exec);
    const { sink, cards, metadata } = recordingSink();
    const result = await coordinator.start(request(sink));
    assert.equal(result.started, true);
    assert.equal(coordinator.status("ws1").status, "running");
    await new Promise((r) => setImmediate(r));
    runs[0].finish(okResult({ exitCode: 1, output: "boom" }));
    await result.done;

    assert.deepEqual(cards.map((c) => [c.runId, c.status]), [["run1", "running"], ["run1", "failed"]]);
    assert.equal(cards[1].diffSummary, "1 file changed, 1 insertion(+)");
    assert.equal(cards[1].outputTail, "boom");
    assert.equal(cards[1].exitCode, 1);
    assert.equal(coordinator.status("ws1").status, "failed");
    assert.deepEqual(metadata.map((m) => m.status), ["running", "failed"]);
    assert.equal(coordinator.isRunning("ws1"), false);
  });

  it("supersedes an older run so it never overwrites newer status", async () => {
    const { exec, runs } = controllableExec();
    const coordinator = setup(exec);
    const { sink, cards } = recordingSink();

    const first = await coordinator.start(request(sink));
    await new Promise((r) => setImmediate(r));
    const second = await coordinator.start(request(sink, { plan: async () => ({ kind: "run", command: "npm run check", commandSource: "explicit", cwd: "/repo" }) }));
    assert.equal(runs[0].signal.aborted, true, "older process is aborted");
    await first.done;
    // The older run closed its own card but left the newer running status alone.
    assert.equal(coordinator.status("ws1").runId, "run2");
    assert.equal(coordinator.status("ws1").status, "running");
    const firstFinal = cards.filter((c) => c.runId === "run1").at(-1);
    assert.equal(firstFinal.status, "error");
    assert.match(firstFinal.outputTail, new RegExp(SUPERSEDED_MESSAGE.replace(/\./g, "\\.")));

    await new Promise((r) => setImmediate(r));
    runs[1].finish(okResult());
    await second.done;
    assert.equal(coordinator.status("ws1").status, "passed");
    assert.equal(coordinator.status("ws1").command, "npm run check");
    assert.equal(cards.filter((c) => c.runId === "run2").at(-1).status, "passed");
  });

  it("drops a run superseded while it is still planning", async () => {
    const { exec, runs } = controllableExec();
    const coordinator = setup(exec);
    const { sink, cards } = recordingSink();
    const gate = deferred();
    const slow = coordinator.start(request(sink, { plan: async () => (await gate.promise, { kind: "run", command: "slow", commandSource: "detected", cwd: "/repo" }) }));
    const fast = await coordinator.start(request(sink));
    gate.resolve();
    const slowResult = await slow;
    assert.equal(slowResult.started, false);
    assert.equal(slowResult.reason, SUPERSEDED_MESSAGE);
    await new Promise((r) => setImmediate(r));
    runs[0].finish(okResult());
    await fast.done;
    assert.equal(runs.length, 1);
    assert.ok(cards.every((c) => c.command === "npm test"));
  });

  it("keeps workspaces independent", async () => {
    const { exec, runs } = controllableExec();
    const coordinator = setup(exec);
    const { sink } = recordingSink();
    const a = await coordinator.start(request(sink, { workspaceId: "a" }));
    const b = await coordinator.start(request(sink, { workspaceId: "b" }));
    await new Promise((r) => setImmediate(r));
    assert.equal(runs.length, 2);
    assert.equal(runs[0].signal.aborted, false);
    runs[0].finish(okResult());
    runs[1].finish(okResult({ exitCode: 2 }));
    await Promise.all([a.done, b.done]);
    assert.deepEqual(
      Object.fromEntries(Object.entries(coordinator.statuses()).map(([k, v]) => [k, v.status])),
      { a: "passed", b: "failed" },
    );
  });

  it("skips cleanly when the plan finds nothing to run", async () => {
    const coordinator = setup(() => assert.fail("must not exec"));
    const { sink, cards, metadata } = recordingSink();
    const result = await coordinator.start(request(sink, { plan: async () => ({ kind: "skip", reason: "No uncommitted changes" }) }));
    assert.deepEqual([result.started, result.reason], [false, "No uncommitted changes"]);
    assert.equal(cards.length, 0);
    assert.equal(metadata.length, 0);
    assert.equal(coordinator.isRunning("ws1"), false);
  });

  it("reports timeouts with a note", async () => {
    const coordinator = setup(async () => okResult({ exitCode: null, timedOut: true, output: "slow test" }));
    const { sink, cards } = recordingSink();
    const result = await coordinator.start(request(sink, { timeoutMs: 5000 }));
    await result.done;
    assert.equal(cards.at(-1).status, "timed_out");
    assert.match(cards.at(-1).outputTail, /Timed out after 5 s\./);
  });

  it("marks output the exec buffer already cut as truncated", async () => {
    const coordinator = setup(async () => okResult({ droppedBytes: 10 }));
    const { sink, cards } = recordingSink();
    await (await coordinator.start(request(sink))).done;
    assert.equal(cards.at(-1).truncated, true);
  });

  it("turns exec and sink failures into an error card without throwing", async () => {
    const coordinator = setup(async () => {
      throw new Error("spawn failed");
    });
    const cards = [];
    const sink = {
      appendCard: async (runId, card) => void cards.push(card),
      writeMetadata: async () => {
        throw new Error("metadata unsupported");
      },
    };
    await (await coordinator.start(request(sink))).done;
    assert.equal(cards.at(-1).status, "error");
    assert.match(cards.at(-1).outputTail, /spawn failed/);
    assert.equal(coordinator.status("ws1").status, "error");
  });

  it("records status but appends no card without an agent", async () => {
    const coordinator = setup(async () => okResult());
    const { sink, cards } = recordingSink();
    await (await coordinator.start(request(sink, { agentId: null }))).done;
    assert.equal(cards.length, 0);
    assert.equal(coordinator.status("ws1").status, "passed");
  });

  it("aborts running processes on dispose and refuses new runs", async () => {
    const { exec, runs } = controllableExec();
    const coordinator = setup(exec);
    const { sink, cards } = recordingSink();
    await coordinator.start(request(sink));
    await new Promise((r) => setImmediate(r));
    await coordinator.dispose();
    assert.equal(runs[0].signal.aborted, true);
    // The status stays at its last published value; no final card after shutdown.
    assert.deepEqual(cards.map((c) => c.status), ["running"]);
    const after = await coordinator.start(request(sink));
    assert.deepEqual([after.started, after.reason], [false, SHUTDOWN_MESSAGE]);
  });
});

/** Exec that takes `exitDelayMs` to exit after abort and records peak concurrency. */
function slowExitExec(exitDelayMs) {
  let live = 0;
  const stats = { peak: 0, runs: [] };
  const exec = ({ command, signal }) => {
    live += 1;
    stats.peak = Math.max(stats.peak, live);
    const gate = deferred();
    const run = { command, signal, finish: (result) => gate.resolve(result) };
    stats.runs.push(run);
    signal.addEventListener(
      "abort",
      () => setTimeout(() => gate.resolve(okResult({ exitCode: null, aborted: true })), exitDelayMs),
      { once: true },
    );
    return gate.promise.finally(() => {
      live -= 1;
    });
  };
  return { exec, stats };
}

const tick = () => new Promise((r) => setImmediate(r));
const runPlan = (command) => async () => ({ kind: "run", command, commandSource: "explicit", cwd: "/repo" });

describe("review fixes: coordinator", () => {
  it("#2 waits for the superseded process to exit before starting the replacement", async () => {
    const { exec, stats } = slowExitExec(100);
    const coordinator = setup(exec);
    const { sink } = recordingSink();
    await coordinator.start(request(sink, { plan: runPlan("first") }));
    await tick();
    const second = coordinator.start(request(sink, { plan: runPlan("second") }));
    await tick();
    assert.equal(stats.runs.length, 1, "replacement has not spawned during the old run's exit");
    const result = await second;
    assert.equal(result.started, true);
    await tick();
    assert.equal(stats.runs.length, 2);
    assert.equal(stats.peak, 1);
    stats.runs[1].finish(okResult());
    await result.done;
    assert.equal(stats.peak, 1);
    assert.equal(coordinator.status("ws1").status, "passed");
  });

  it("#2 an even newer request supersedes one still waiting for the old process", async () => {
    const { exec, stats } = slowExitExec(50);
    const coordinator = setup(exec);
    const { sink } = recordingSink();
    await coordinator.start(request(sink, { plan: runPlan("first") }));
    await tick();
    const second = coordinator.start(request(sink, { plan: runPlan("second") }));
    const third = coordinator.start(request(sink, { plan: runPlan("third") }));
    const [b, c] = await Promise.all([second, third]);
    assert.equal(b.started, false);
    assert.equal(c.started, true);
    await tick();
    assert.deepEqual(stats.runs.map((r) => r.command), ["first", "third"]);
    stats.runs[1].finish(okResult());
    await c.done;
    assert.equal(stats.peak, 1);
    assert.equal(coordinator.status("ws1").command, "third");
    assert.equal(coordinator.status("ws1").status, "passed");
    assert.equal(coordinator.isRunning("ws1"), false);
  });

  it("#3 a skipped replacement never leaves status stuck on running", async () => {
    const { exec, runs } = controllableExec();
    const coordinator = setup(exec);
    const { sink } = recordingSink();
    const live = await coordinator.start(request(sink));
    await tick();

    const replacement = await coordinator.start(
      request(sink, { trigger: "auto", plan: async () => ({ kind: "skip", reason: "No uncommitted changes" }) }),
    );
    assert.equal(replacement.started, false);
    // The skipped request leaves the live run alone, so "running" is still true.
    assert.equal(runs[0].signal.aborted, false);
    assert.equal(coordinator.isRunning("ws1"), true);
    assert.equal(coordinator.status("ws1").status, "running");

    runs[0].finish(okResult());
    await live.done;
    assert.equal(coordinator.isRunning("ws1"), false);
    assert.notEqual(coordinator.status("ws1").status, "running");
  });

  it("#3 a replacement whose plan throws is a skip and keeps the invariant", async () => {
    const { exec, runs } = controllableExec();
    const coordinator = setup(exec);
    const { sink } = recordingSink();
    const live = await coordinator.start(request(sink));
    await tick();
    const replacement = await coordinator.start(request(sink, { plan: async () => { throw new Error("git missing"); } }));
    assert.deepEqual([replacement.started, replacement.reason], [false, "git missing"]);
    runs[0].finish(okResult({ exitCode: 1 }));
    await live.done;
    assert.equal(coordinator.isRunning("ws1"), false);
    assert.equal(coordinator.status("ws1").status, "failed");
  });

  it("#3 status leaves running whenever nothing is running, across mixed request sequences", async () => {
    const { exec, stats } = slowExitExec(10);
    const coordinator = setup(exec);
    const { sink } = recordingSink();
    const skip = async () => ({ kind: "skip", reason: "skip" });
    const results = [];
    results.push(await coordinator.start(request(sink, { plan: runPlan("a") })));
    await tick();
    results.push(
      ...(await Promise.all([
        coordinator.start(request(sink, { plan: runPlan("b") })),
        coordinator.start(request(sink, { plan: skip })),
        coordinator.start(request(sink, { plan: runPlan("c") })),
        coordinator.start(request(sink, { plan: skip })),
      ])),
    );
    await tick();
    for (const run of stats.runs) run.finish(okResult());
    await Promise.all(results.map((r) => r.done));
    assert.equal(stats.peak, 1);
    assert.equal(coordinator.isRunning("ws1"), false);
    assert.equal(coordinator.status("ws1").status, "passed");
    assert.equal(coordinator.status("ws1").command, "c");
  });

  it("#4 serializes metadata writes so a slow earlier write cannot overwrite a newer one", async () => {
    const coordinator = setup(async () => okResult());
    const writes = [];
    let persisted = null;
    let inFlight = 0;
    let peak = 0;
    const sink = {
      appendCard: async () => {},
      writeMetadata: (status) => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        const gate = deferred();
        writes.push({ status, gate });
        return gate.promise.then(() => {
          persisted = status.status;
          inFlight -= 1;
        });
      },
    };
    const result = await coordinator.start(request(sink));
    await result.done;
    // The final "passed" status is known, but its write must wait behind the "running" write.
    assert.equal(coordinator.status("ws1").status, "passed");
    assert.equal(writes.length, 1);
    assert.equal(writes[0].status.status, "running");
    writes[0].gate.resolve();
    await tick();
    await tick();
    assert.equal(writes.length, 2);
    assert.equal(writes[1].status.status, "passed");
    writes[1].gate.resolve();
    await coordinator.dispose();
    assert.equal(persisted, "passed");
    assert.equal(peak, 1);
  });

  it("#4 coalesces queued metadata writes and dispose waits for them", async () => {
    const { exec, stats } = slowExitExec(0);
    const coordinator = setup(exec);
    const persisted = [];
    const gates = [];
    const sink = {
      appendCard: async () => {},
      writeMetadata: (status) => {
        const gate = deferred();
        gates.push(gate);
        return gate.promise.then(() => void persisted.push(`${status.command}:${status.status}`));
      },
    };
    await coordinator.start(request(sink, { plan: runPlan("a") }));
    await tick();
    const b = await coordinator.start(request(sink, { plan: runPlan("b") }));
    await tick();
    stats.runs[1].finish(okResult());
    await b.done;
    const disposing = coordinator.dispose();
    // Resolve whatever writes get issued, newest first where several are pending.
    while (gates.length > 0) {
      gates.splice(0).reverse().forEach((gate) => gate.resolve());
      await tick();
      await tick();
    }
    await disposing;
    assert.equal(persisted.at(-1), "b:passed");
    // "b:running" was queued behind the in-flight "a:running" write and replaced before it started.
    assert.ok(!persisted.includes("b:running"), persisted.join(","));
  });
});
