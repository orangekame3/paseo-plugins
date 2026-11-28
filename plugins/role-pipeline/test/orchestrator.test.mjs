import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  BUSY_MESSAGE,
  CANCELLED_MESSAGE,
  createPipelineCoordinator,
  formatGitContext,
  NO_VERDICT_MESSAGE,
  READY_MESSAGE,
  SHUTDOWN_MESSAGE,
} from "../server/orchestrator.ts";
import { parseWorkerVerdict } from "../shared/verdict.ts";

function deferred() {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

const APPROVE = { status: "idle", text: "All checks pass.\nVERDICT: APPROVE" };
const CHANGES = (finding = "src/a.ts: missing null check") => ({ status: "idle", text: `${finding}\nVERDICT: CHANGES_REQUESTED` });
const DONE = { status: "idle", text: "Implemented." };

const GIT = { available: true, branch: "feat/x", statusLines: [" M src/a.ts"], totalChanged: 1, shortstat: "1 file changed, 2 insertions(+)" };

const SETTINGS = { maxFixRounds: 2, stageTimeoutMinutes: 15, runWorkersInBackground: false };

/**
 * A scripted Paseo environment. `scripts[role]` is the queue of turns workers of that role play, in
 * order, across every worker of the role. A turn with `gate` waits until the test resolves it.
 */
function makeEnv({ scripts = {}, roles = {}, reuse = {}, interruptMode = "ok" } = {}) {
  const queues = { implementer: [...(scripts.implementer ?? [])], reviewer: [...(scripts.reviewer ?? [])], gitOps: [...(scripts.gitOps ?? [])] };
  const created = [];
  const cards = [];
  const metadata = [];
  const prompts = [];
  const reuseCalls = [];
  let ids = 0;

  function fakeWorker(role, agentId) {
    let lastText = null;
    const worker = {
      agentId,
      role,
      interrupts: 0,
      pendingGate: null,
      async play(prompt) {
        prompts.push({ role, agentId, prompt });
        const turn = queues[role].shift() ?? { status: "idle", text: "" };
        if (turn.gate) {
          worker.pendingGate = turn.gate;
          const override = await turn.gate.promise;
          worker.pendingGate = null;
          if (override) return override;
        }
        if (turn.throws) throw new Error(turn.throws);
        lastText = turn.text ?? null;
        return { status: turn.status ?? "idle", error: turn.error ?? null, lastMessage: turn.lastMessage ?? null };
      },
      waitForFinish: () => worker.play(worker.initialPrompt),
      run: (prompt) => worker.play(prompt),
      latestText: async () => lastText,
      /** Still running after an unconfirmed stop, until the test clears it. */
      busy: false,
      interruptMode,
      interrupt: async () => {
        worker.interrupts += 1;
        if (worker.interruptMode === "reject") {
          worker.busy = true;
          throw new Error("reload failed");
        }
        if (worker.interruptMode === "stall") {
          worker.busy = true;
          return new Promise(() => {});
        }
        if (worker.interruptMode === "unconfirmed") {
          worker.busy = true;
          return false;
        }
        worker.busy = false;
        worker.pendingGate?.resolve({ status: "idle", error: null, lastMessage: null });
        return true;
      },
      isBusy: async () => worker.busy,
    };
    return worker;
  }

  const env = {
    async resolveRole(role) {
      if (roles[role]?.gate) await roles[role].gate.promise;
      if (roles[role]?.error) return { ok: false, error: roles[role].error };
      return { ok: true, profileId: `${role}-profile`, profileName: `${role} profile`, config: { provider: `p/${role}` } };
    },
    async gitContext() {
      return GIT;
    },
    async createWorker(input) {
      const gate = scripts.createGate?.[input.role];
      if (gate) {
        const outcome = await gate.promise;
        if (outcome === "reject") throw new Error("creation failed late");
      }
      if (scripts.createThrows?.[input.role]) throw new Error(scripts.createThrows[input.role]);
      const worker = fakeWorker(input.role, `${input.role}-${++ids}`);
      worker.initialPrompt = input.prompt;
      created.push({ input, worker });
      return worker;
    },
    async reuseWorker(agentId) {
      reuseCalls.push(agentId);
      const role = reuse[agentId];
      if (!role) return null;
      const worker = fakeWorker(role, agentId);
      created.push({ input: { role, reused: true }, worker });
      return worker;
    },
    async publishCard(run) {
      cards.push(structuredClone(run));
    },
    async writeMetadata(run) {
      metadata.push({ runId: run.runId, status: run.status, stage: run.stage });
    },
  };
  return { env, created, cards, metadata, prompts, reuseCalls };
}

function setup(deps = {}) {
  let ids = 0;
  return createPipelineCoordinator({
    parseVerdict: parseWorkerVerdict,
    newRunId: () => `run${++ids}`,
    log: () => {},
    ...deps,
  });
}

const qa = (env, overrides = {}) => ({ mode: "qa", workspaceId: "ws1", triggerAgentId: "agent1", task: null, settings: SETTINGS, env, ...overrides });
const ship = (env, overrides = {}) => ({ mode: "ship", workspaceId: "ws1", triggerAgentId: "agent1", task: "Add a toggle", settings: SETTINGS, env, ...overrides });

async function finished(result) {
  assert.equal(result.started, true, result.reason);
  await result.done;
}

describe("qa mode", () => {
  it("approves, records the reviewer, and reports Ready for Git Ops", async () => {
    const coordinator = setup();
    const { env, created, cards, metadata, prompts } = makeEnv({ scripts: { reviewer: [APPROVE] } });
    const result = await coordinator.start(qa(env, { task: "error handling" }));
    assert.equal(result.run.status, "running");
    await finished(result);

    const run = coordinator.runs("ws1")[0];
    assert.equal(run.status, "approved");
    assert.equal(run.stage, "done");
    assert.equal(run.verdict, "approve");
    assert.equal(run.message, READY_MESSAGE);
    assert.equal(run.summary, "All checks pass.");
    assert.deepEqual(run.workers.map((w) => [w.role, w.agentId, w.profileId]), [["reviewer", "reviewer-1", "reviewer-profile"]]);
    assert.ok(run.finishedAt);
    assert.equal(created.length, 1);
    assert.equal(created[0].input.config.provider, "p/reviewer");
    assert.equal(created[0].input.parentAgentId, "agent1");
    assert.equal(created[0].input.background, false);

    const prompt = prompts[0].prompt;
    assert.match(prompt, /Review focus from the user:\nerror handling/);
    assert.match(prompt, /VERDICT: APPROVE\nVERDICT: CHANGES_REQUESTED/);
    assert.match(prompt, /Do NOT run git commit, git push/);
    assert.match(prompt, /Do not modify project files/);
    assert.match(prompt, /Branch: feat\/x/);

    assert.equal(metadata.at(-1).status, "approved");
    assert.equal(metadata[0].status, "running");
    assert.equal(cards.at(-1).status, "approved");
    assert.ok(cards.every((card) => card.runId === "run1"));
    assert.equal(coordinator.isRunning("ws1"), false);
  });

  it("maps CHANGES_REQUESTED and keeps the findings", async () => {
    const coordinator = setup();
    const { env } = makeEnv({ scripts: { reviewer: [CHANGES("src/b.ts: off by one")] } });
    await finished(await coordinator.start(qa(env)));
    const run = coordinator.runs("ws1")[0];
    assert.equal(run.status, "changes_requested");
    assert.equal(run.verdict, "changes_requested");
    assert.equal(run.summary, "src/b.ts: off by one");
  });

  it("never treats a reply without a verdict as approval", async () => {
    const coordinator = setup();
    const { env } = makeEnv({ scripts: { reviewer: [{ status: "idle", text: "Looks great, approve!" }] } });
    await finished(await coordinator.start(qa(env)));
    const run = coordinator.runs("ws1")[0];
    assert.equal(run.status, "needs_review");
    assert.equal(run.verdict, "unknown");
    assert.equal(run.message, NO_VERDICT_MESSAGE);
  });

  it("falls back to the turn's last message when the timeline has no verdict", async () => {
    const coordinator = setup();
    const { env } = makeEnv({ scripts: { reviewer: [{ status: "idle", text: null, lastMessage: "VERDICT: APPROVE" }] } });
    await finished(await coordinator.start(qa(env)));
    assert.equal(coordinator.runs("ws1")[0].status, "approved");
  });

  it("does not append cards without a triggering agent but still writes metadata", async () => {
    const coordinator = setup();
    const { env, cards, metadata } = makeEnv({ scripts: { reviewer: [APPROVE] } });
    await finished(await coordinator.start(qa(env, { triggerAgentId: null })));
    assert.equal(cards.length, 0);
    assert.ok(metadata.length > 0);
  });

  it("runs workers in the background when the setting asks for it", async () => {
    const coordinator = setup();
    const { env, created } = makeEnv({ scripts: { reviewer: [APPROVE] } });
    await finished(await coordinator.start(qa(env, { settings: { ...SETTINGS, runWorkersInBackground: true } })));
    assert.equal(created[0].input.background, true);
  });
});

describe("ship mode", () => {
  it("requires a task", async () => {
    const coordinator = setup();
    const { env, created } = makeEnv();
    const result = await coordinator.start(ship(env, { task: "   " }));
    assert.equal(result.started, false);
    assert.match(result.reason, /Describe the task/);
    assert.equal(created.length, 0);
    assert.equal(coordinator.isRunning("ws1"), false);
  });

  it("implements, reviews, and stops at Ready for Git Ops without launching Git Ops", async () => {
    const coordinator = setup();
    const { env, created, prompts } = makeEnv({ scripts: { implementer: [DONE], reviewer: [APPROVE] } });
    const stages = [];
    coordinator.subscribe((_ws, runs) => stages.push(runs[0].stage));
    await finished(await coordinator.start(ship(env)));
    const run = coordinator.runs("ws1")[0];
    assert.equal(run.status, "approved");
    assert.equal(run.fixRound, 0);
    assert.deepEqual(created.map((c) => c.input.role), ["implementer", "reviewer"]);
    assert.ok(!created.some((c) => c.input.role === "gitOps"));
    assert.deepEqual([...new Set(stages)], ["implement", "qa", "done"]);
    assert.match(prompts[0].prompt, /Task:\nAdd a toggle/);
    assert.match(prompts[0].prompt, /Do NOT run git commit, git push/);
    assert.match(prompts[1].prompt, /The Implementer was asked to do this task:\nAdd a toggle/);
    assert.match(created[0].input.title, /^Implementer: Add a toggle/);
  });

  it("loops fix rounds on the same workers until approval", async () => {
    const coordinator = setup();
    const { env, created, prompts } = makeEnv({
      scripts: { implementer: [DONE, DONE], reviewer: [CHANGES("src/a.ts: missing null check"), APPROVE] },
    });
    await finished(await coordinator.start(ship(env)));
    const run = coordinator.runs("ws1")[0];
    assert.equal(run.status, "approved");
    assert.equal(run.fixRound, 1);
    assert.equal(created.length, 2, "the same Implementer and Reviewer are reused");
    assert.deepEqual(prompts.map((p) => p.agentId), ["implementer-1", "reviewer-2", "implementer-1", "reviewer-2"]);
    assert.match(prompts[2].prompt, /fix round 1 of 2/);
    assert.match(prompts[2].prompt, /src\/a\.ts: missing null check/);
    assert.match(prompts[2].prompt, /Do NOT run git commit/);
    assert.match(prompts[3].prompt, /The Implementer addressed your findings \(fix round 1 of 2\)/);
    assert.match(prompts[3].prompt, /VERDICT: APPROVE/);
    assert.equal(run.workers.length, 2);
  });

  it("stops with changes requested when fix rounds run out", async () => {
    const coordinator = setup();
    const { env, prompts } = makeEnv({
      scripts: { implementer: [DONE, DONE, DONE], reviewer: [CHANGES("one"), CHANGES("two"), CHANGES("three")] },
    });
    await finished(await coordinator.start(ship(env)));
    const run = coordinator.runs("ws1")[0];
    assert.equal(run.status, "changes_requested");
    assert.equal(run.fixRound, 2);
    assert.equal(run.summary, "three");
    assert.match(run.message, /after 2 fix rounds/);
    assert.equal(prompts.filter((p) => p.role === "implementer").length, 3);
    assert.equal(prompts.filter((p) => p.role === "reviewer").length, 3);
  });

  it("skips fix rounds when maxFixRounds is 0", async () => {
    const coordinator = setup();
    const { env, prompts } = makeEnv({ scripts: { implementer: [DONE], reviewer: [CHANGES()] } });
    await finished(await coordinator.start(ship(env, { settings: { ...SETTINGS, maxFixRounds: 0 } })));
    const run = coordinator.runs("ws1")[0];
    assert.equal(run.status, "changes_requested");
    assert.equal(run.fixRound, 0);
    assert.match(run.message, /Automatic fix rounds are off/);
    assert.equal(prompts.length, 2);
  });

  it("stops the loop when a re-review gives no verdict", async () => {
    const coordinator = setup();
    const { env } = makeEnv({ scripts: { implementer: [DONE, DONE], reviewer: [CHANGES(), { status: "idle", text: "hmm" }] } });
    await finished(await coordinator.start(ship(env)));
    const run = coordinator.runs("ws1")[0];
    assert.equal(run.status, "needs_review");
    assert.equal(run.fixRound, 1);
  });

  it("refuses to start when a role cannot be resolved", async () => {
    const coordinator = setup();
    const { env, created } = makeEnv({ roles: { implementer: { error: "No Agent Profile matches the Implementer role." } } });
    const result = await coordinator.start(ship(env));
    assert.equal(result.started, false);
    assert.match(result.reason, /Implementer role/);
    assert.equal(created.length, 0);
    assert.equal(coordinator.isRunning("ws1"), false);
    assert.equal(coordinator.runs("ws1").length, 0);
  });
});

describe("stopping states", () => {
  it("keeps the workspace reserved while a worker waits for permission, and cancel still works", async () => {
    const coordinator = setup({ attentionPollMs: 1 });
    const gate = deferred();
    const { env, created } = makeEnv({ scripts: { implementer: [{ status: "permission" }, { gate }] } });
    const result = await coordinator.start(ship(env));
    for (let i = 0; i < 20 && coordinator.runs("ws1")[0]?.status !== "paused_attention"; i++) await tick();
    const paused = coordinator.runs("ws1")[0];
    assert.equal(paused.status, "paused_attention");
    assert.equal(paused.attentionAgentId, "implementer-1");
    assert.equal(paused.finishedAt, null);
    assert.equal(coordinator.isRunning("ws1"), true);
    // A second writer is refused while the paused worker could still resume.
    const second = await coordinator.start(ship(makeEnv().env));
    assert.deepEqual([second.started, second.reason], [false, BUSY_MESSAGE]);
    const fix = await coordinator.start(qa(makeEnv().env));
    assert.equal(fix.started, false);

    assert.deepEqual(await coordinator.cancel("ws1"), { cancelled: true });
    await result.done;
    const run = coordinator.runs("ws1")[0];
    assert.equal(run.status, "cancelled");
    assert.equal(run.attentionAgentId, null);
    assert.equal(created[0].worker.interrupts, 1, "the paused worker is stopped");
    assert.equal(created.length, 1, "QA never starts");
    assert.equal(coordinator.isRunning("ws1"), false);
  });

  it("resumes automatically once the permission is resolved and the turn finishes", async () => {
    const coordinator = setup({ attentionPollMs: 1 });
    const { env, created } = makeEnv({
      scripts: { implementer: [{ status: "permission" }, { status: "permission" }, DONE], reviewer: [{ status: "permission" }, APPROVE] },
    });
    const statuses = [];
    coordinator.subscribe((_ws, runs) => statuses.push(runs[0].status));
    await finished(await coordinator.start(ship(env)));
    const run = coordinator.runs("ws1")[0];
    assert.equal(run.status, "approved");
    assert.equal(run.attentionAgentId, null);
    assert.deepEqual(created.map((c) => c.input.role), ["implementer", "reviewer"]);
    const transitions = statuses.filter((status, index) => status !== statuses[index - 1]);
    assert.deepEqual(transitions, ["running", "paused_attention", "running", "paused_attention", "running", "approved"]);
  });

  it("fails and interrupts a worker whose permission stays pending past the stage budget", async () => {
    const coordinator = setup({ attentionPollMs: 1, guardGraceMs: 5 });
    const turns = Array.from({ length: 500 }, () => ({ status: "permission" }));
    const { env, created } = makeEnv({ scripts: { reviewer: turns } });
    await finished(await coordinator.start(qa(env, { settings: { ...SETTINGS, stageTimeoutMinutes: 0.0002 } })));
    const run = coordinator.runs("ws1")[0];
    assert.equal(run.status, "failed");
    assert.match(run.message, /did not finish/);
    assert.equal(created[0].worker.interrupts, 1);
    assert.equal(coordinator.isRunning("ws1"), false);
  });

  it("fails and interrupts a worker that times out", async () => {
    const coordinator = setup();
    const { env, created } = makeEnv({ scripts: { implementer: [DONE], reviewer: [{ status: "timeout" }] } });
    await finished(await coordinator.start(ship(env)));
    const run = coordinator.runs("ws1")[0];
    assert.equal(run.status, "failed");
    assert.equal(run.stage, "qa");
    assert.match(run.message, /Reviewer & QA did not finish within 15 min/);
    assert.equal(created[1].worker.interrupts, 1);
  });

  it("times out on its own when the worker never answers", async () => {
    const coordinator = setup({ guardGraceMs: 5 });
    const gate = deferred();
    const { env, created } = makeEnv({ scripts: { reviewer: [{ gate }] } });
    await finished(await coordinator.start(qa(env, { settings: { ...SETTINGS, stageTimeoutMinutes: 0.0001 } })));
    assert.equal(coordinator.runs("ws1")[0].status, "failed");
    assert.equal(created[0].worker.interrupts, 1);
  });

  it("fails with the worker's error", async () => {
    const coordinator = setup();
    const { env } = makeEnv({ scripts: { reviewer: [{ status: "error", error: "provider crashed" }] } });
    await finished(await coordinator.start(qa(env)));
    const run = coordinator.runs("ws1")[0];
    assert.equal(run.status, "failed");
    assert.match(run.message, /provider crashed/);
  });

  it("fails when a turn throws", async () => {
    const coordinator = setup();
    const { env } = makeEnv({ scripts: { reviewer: [{ throws: "socket closed" }] } });
    await finished(await coordinator.start(qa(env)));
    const run = coordinator.runs("ws1")[0];
    assert.equal(run.status, "failed");
    assert.match(run.message, /socket closed/);
  });

  it("fails when a worker cannot be created", async () => {
    const coordinator = setup();
    const { env } = makeEnv({ scripts: { createThrows: { implementer: "provider unavailable" } } });
    await finished(await coordinator.start(ship(env)));
    const run = coordinator.runs("ws1")[0];
    assert.equal(run.status, "failed");
    assert.match(run.message, /Could not start Implementer: provider unavailable/);
  });
});

describe("concurrency and cancellation", () => {
  it("allows one run per workspace and keeps workspaces independent", async () => {
    const coordinator = setup();
    const gate = deferred();
    const { env } = makeEnv({ scripts: { implementer: [{ gate }], reviewer: [APPROVE, APPROVE] } });
    const first = await coordinator.start(ship(env));
    assert.equal(first.started, true);
    await tick();

    const second = await coordinator.start(qa(env));
    assert.deepEqual([second.started, second.reason], [false, BUSY_MESSAGE]);
    const other = await coordinator.start(qa(env, { workspaceId: "ws2" }));
    assert.equal(other.started, true);
    await other.done;
    assert.equal(coordinator.runs("ws2")[0].status, "approved");

    gate.resolve();
    await first.done;
    assert.equal(coordinator.runs("ws1")[0].status, "approved");
    const third = await coordinator.start(qa(makeEnv({ scripts: { reviewer: [APPROVE] } }).env));
    await finished(third);
  });

  it("reserves the workspace while profiles are resolving", async () => {
    const coordinator = setup();
    const gate = deferred();
    const { env } = makeEnv({ roles: { reviewer: { gate } }, scripts: { reviewer: [APPROVE] } });
    const pendingStart = coordinator.start(qa(env));
    const competing = await coordinator.start(qa(env));
    assert.deepEqual([competing.started, competing.reason], [false, BUSY_MESSAGE]);
    gate.resolve();
    await finished(await pendingStart);
  });

  it("cancels a running stage, interrupts the worker, and frees the workspace", async () => {
    const coordinator = setup();
    const gate = deferred();
    const { env, created } = makeEnv({ scripts: { implementer: [{ gate }] } });
    const result = await coordinator.start(ship(env));
    await tick();
    assert.equal(coordinator.isRunning("ws1"), true);
    const cancelled = await coordinator.cancel("ws1");
    assert.deepEqual(cancelled, { cancelled: true });
    await result.done;
    const run = coordinator.runs("ws1")[0];
    assert.equal(run.status, "cancelled");
    assert.equal(run.message, CANCELLED_MESSAGE);
    assert.equal(run.stage, "implement");
    assert.equal(created[0].worker.interrupts, 1);
    assert.equal(coordinator.isRunning("ws1"), false);
    assert.equal(created.length, 1, "QA never starts after cancel");
  });

  it("cancels during preparation without creating a run", async () => {
    const coordinator = setup();
    const gate = deferred();
    const { env, created } = makeEnv({ roles: { reviewer: { gate } } });
    const pendingStart = coordinator.start(qa(env));
    const cancelling = coordinator.cancel("ws1");
    gate.resolve();
    const result = await pendingStart;
    assert.deepEqual([result.started, result.reason], [false, CANCELLED_MESSAGE]);
    assert.deepEqual(await cancelling, { cancelled: true });
    assert.equal(created.length, 0);
    assert.equal(coordinator.runs("ws1").length, 0);
  });

  it("reports when there is nothing to cancel", async () => {
    const coordinator = setup();
    const result = await coordinator.cancel("ws1");
    assert.equal(result.cancelled, false);
    assert.match(result.reason, /No pipeline is running/);
  });

  it("aborts everything on dispose and refuses new runs", async () => {
    const coordinator = setup();
    const gate = deferred();
    const { env, created, metadata } = makeEnv({ scripts: { reviewer: [{ gate }] } });
    const result = await coordinator.start(qa(env));
    await tick();
    await coordinator.dispose();
    await result.done;
    const run = coordinator.runs("ws1")[0];
    assert.equal(run.status, "cancelled");
    assert.equal(run.message, SHUTDOWN_MESSAGE);
    assert.equal(created[0].worker.interrupts, 1);
    assert.equal(metadata.at(-1).status, "cancelled", "the final status is still written");
    const after = await coordinator.start(qa(env));
    assert.deepEqual([after.started, after.reason], [false, SHUTDOWN_MESSAGE]);
  });
});

describe("unconfirmed worker stops", () => {
  it("keeps the workspace locked when interrupt rejects, until a retried cancel confirms the stop", async () => {
    const coordinator = setup({ unresolvedPollMs: 60_000 });
    const gate = deferred();
    const { env, created } = makeEnv({ scripts: { implementer: [{ gate }] }, interruptMode: "reject" });
    const result = await coordinator.start(ship(env));
    await tick();
    const cancelled = await coordinator.cancel("ws1");
    await result.done;
    assert.equal(cancelled.cancelled, false);
    assert.match(cancelled.reason, /implementer-1/);
    const run = coordinator.runs("ws1")[0];
    assert.equal(run.status, "cancelled");
    assert.equal(run.unresolvedWorkerId, "implementer-1");
    assert.match(run.message, /Could not confirm that worker implementer-1 stopped/);
    assert.equal(coordinator.isRunning("ws1"), true, "the workspace stays locked");

    const overlapping = await coordinator.start(qa(makeEnv({ scripts: { reviewer: [APPROVE] } }).env));
    assert.equal(overlapping.started, false);
    assert.match(overlapping.reason, /Worker implementer-1 from the last run may still be running/);

    const worker = created[0].worker;
    worker.interruptMode = "ok";
    assert.deepEqual(await coordinator.cancel("ws1"), { cancelled: true });
    assert.equal(worker.interrupts, 2, "cancel retried the stop");
    assert.equal(coordinator.isRunning("ws1"), false);
    const released = coordinator.runs("ws1")[0];
    assert.equal(released.unresolvedWorkerId, null);
    assert.match(released.message, /workspace is free again/);
    await finished(await coordinator.start(qa(makeEnv({ scripts: { reviewer: [APPROVE] } }).env)));
    await coordinator.dispose();
  });

  it("releases the lock on the next start once the worker has finished on its own", async () => {
    const coordinator = setup({ unresolvedPollMs: 60_000 });
    const gate = deferred();
    const { env, created } = makeEnv({ scripts: { reviewer: [{ gate }] }, interruptMode: "unconfirmed" });
    const result = await coordinator.start(qa(env));
    await tick();
    await coordinator.cancel("ws1");
    await result.done;
    assert.equal(coordinator.isRunning("ws1"), true);
    created[0].worker.busy = false;
    await finished(await coordinator.start(qa(makeEnv({ scripts: { reviewer: [APPROVE] } }).env)));
    assert.equal(coordinator.runs("ws1")[1].unresolvedWorkerId, null);
    await coordinator.dispose();
  });

  it("keeps the lock when interrupt stalls past its deadline, then a background check frees it", async () => {
    const coordinator = setup({ interruptWaitMs: 5, unresolvedPollMs: 5 });
    const gate = deferred();
    const { env, created } = makeEnv({ scripts: { implementer: [{ gate }] }, interruptMode: "stall" });
    const result = await coordinator.start(ship(env));
    await tick();
    const cancelled = await coordinator.cancel("ws1");
    await result.done;
    assert.equal(cancelled.cancelled, false);
    assert.equal(coordinator.isRunning("ws1"), true);
    assert.equal((await coordinator.start(qa(makeEnv().env))).started, false);

    // Still busy: several background checks pass without releasing.
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(coordinator.isRunning("ws1"), true);
    created[0].worker.busy = false;
    for (let i = 0; i < 50 && coordinator.isRunning("ws1"); i++) await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(coordinator.isRunning("ws1"), false, "released once the worker is confirmed idle");
    assert.equal(coordinator.runs("ws1")[0].unresolvedWorkerId, null);
    await coordinator.dispose();
  });

  it("locks after a stage timeout whose stop is not confirmed", async () => {
    const coordinator = setup({ unresolvedPollMs: 60_000 });
    const { env } = makeEnv({ scripts: { reviewer: [{ status: "timeout" }] }, interruptMode: "unconfirmed" });
    await finished(await coordinator.start(qa(env)));
    const run = coordinator.runs("ws1")[0];
    assert.equal(run.status, "failed");
    assert.equal(run.unresolvedWorkerId, "reviewer-1");
    assert.equal(coordinator.isRunning("ws1"), true);
    await coordinator.dispose();
    assert.equal(coordinator.isRunning("ws1"), false, "dispose clears lingering locks and timers");
  });
});

describe("cancel while a worker is being created", () => {
  const settle = async (coordinator, predicate) => {
    for (let i = 0; i < 50 && !predicate(); i++) await tick();
  };

  it("keeps the lock until the late worker is stopped, adopting it when the stop fails", async () => {
    const coordinator = setup({ unresolvedPollMs: 60_000 });
    const gate = deferred();
    const { env, created } = makeEnv({ scripts: { createGate: { implementer: gate } }, interruptMode: "reject" });
    const result = await coordinator.start(ship(env));
    await tick();
    const cancelled = await coordinator.cancel("ws1");
    await result.done;
    assert.equal(cancelled.cancelled, true);
    assert.equal(coordinator.runs("ws1")[0].status, "cancelled");
    assert.match(coordinator.runs("ws1")[0].message, /still being created/);
    assert.equal(coordinator.isRunning("ws1"), true, "locked while creation is pending");

    const overlapping = await coordinator.start(qa(makeEnv({ scripts: { reviewer: [APPROVE] } }).env));
    assert.equal(overlapping.started, false);
    assert.match(overlapping.reason, /still being created/);
    assert.equal((await coordinator.cancel("ws1")).cancelled, false);

    gate.resolve();
    await settle(coordinator, () => coordinator.runs("ws1")[0].unresolvedWorkerId !== null);
    const run = coordinator.runs("ws1")[0];
    assert.equal(run.unresolvedWorkerId, "implementer-1");
    assert.ok(run.workers.some((worker) => worker.agentId === "implementer-1"), "the late worker is listed");
    assert.doesNotMatch(run.message, /still being created/);
    assert.equal(created[0].worker.interrupts, 1);
    assert.equal(coordinator.isRunning("ws1"), true);
    const blocked = await coordinator.start(qa(makeEnv().env));
    assert.match(blocked.reason, /Worker implementer-1 from the last run may still be running/);

    created[0].worker.interruptMode = "ok";
    assert.deepEqual(await coordinator.cancel("ws1"), { cancelled: true });
    assert.equal(coordinator.isRunning("ws1"), false);
    await finished(await coordinator.start(qa(makeEnv({ scripts: { reviewer: [APPROVE] } }).env)));
    await coordinator.dispose();
  });

  it("frees the workspace when the late worker stops cleanly", async () => {
    const coordinator = setup();
    const gate = deferred();
    const { env, created } = makeEnv({ scripts: { createGate: { reviewer: gate } } });
    const result = await coordinator.start(qa(env));
    await tick();
    await coordinator.cancel("ws1");
    await result.done;
    assert.equal(coordinator.isRunning("ws1"), true);
    gate.resolve();
    await settle(coordinator, () => !coordinator.isRunning("ws1"));
    assert.equal(coordinator.isRunning("ws1"), false);
    assert.equal(created[0].worker.interrupts, 1);
    const run = coordinator.runs("ws1")[0];
    assert.equal(run.unresolvedWorkerId, null);
    assert.match(run.message, /was stopped and the workspace is free again/);
  });

  it("frees the workspace when the late creation fails", async () => {
    const coordinator = setup();
    const gate = deferred();
    const { env, created } = makeEnv({ scripts: { createGate: { reviewer: gate } } });
    const result = await coordinator.start(qa(env));
    await tick();
    await coordinator.cancel("ws1");
    await result.done;
    gate.resolve("reject");
    await settle(coordinator, () => !coordinator.isRunning("ws1"));
    assert.equal(coordinator.isRunning("ws1"), false);
    assert.equal(created.length, 0);
    assert.match(coordinator.runs("ws1")[0].message, /never started/);
  });

  it("disposes cleanly while a creation is pending", async () => {
    const coordinator = setup();
    const gate = deferred();
    const { env, created } = makeEnv({ scripts: { createGate: { reviewer: gate } } });
    const result = await coordinator.start(qa(env));
    await tick();
    await coordinator.dispose();
    await result.done;
    assert.equal(coordinator.isRunning("ws1"), false);
    gate.resolve();
    await tick();
    await tick();
    assert.equal(created[0].worker.interrupts, 1, "a worker that appears after shutdown gets one stop attempt");
  });
});

describe("manual fix round", () => {
  it("refuses without a run that requested changes", async () => {
    const coordinator = setup();
    const { env } = makeEnv({ scripts: { reviewer: [APPROVE] } });
    const none = await coordinator.runFixRound({ workspaceId: "ws1", triggerAgentId: null, settings: SETTINGS, env });
    assert.equal(none.started, false);
    await finished(await coordinator.start(qa(env)));
    const afterApproval = await coordinator.runFixRound({ workspaceId: "ws1", triggerAgentId: null, settings: SETTINGS, env });
    assert.equal(afterApproval.started, false);
  });

  it("reuses live workers and runs one fix then QA round", async () => {
    const coordinator = setup();
    const first = makeEnv({ scripts: { implementer: [DONE], reviewer: [CHANGES("first finding")] } });
    await finished(await coordinator.start(ship(first.env, { settings: { ...SETTINGS, maxFixRounds: 0 } })));
    const previous = coordinator.runs("ws1")[0];
    assert.equal(previous.status, "changes_requested");

    const second = makeEnv({
      scripts: { implementer: [DONE], reviewer: [APPROVE] },
      reuse: { "implementer-1": "implementer", "reviewer-2": "reviewer" },
    });
    const result = await coordinator.runFixRound({ workspaceId: "ws1", triggerAgentId: null, settings: SETTINGS, env: second.env });
    await finished(result);
    const run = coordinator.runs("ws1")[0];
    assert.equal(run.mode, "fix");
    assert.equal(run.status, "approved");
    assert.equal(run.parentRunId, previous.runId);
    assert.equal(run.fixRound, 1);
    assert.equal(run.task, "Add a toggle");
    assert.equal(run.triggerAgentId, "agent1", "inherits the triggering agent");
    assert.deepEqual(second.reuseCalls, ["implementer-1", "reviewer-2"]);
    assert.ok(second.created.every((c) => c.input.reused), "no new workers");
    assert.match(second.prompts[0].prompt, /first finding/);
    assert.match(second.prompts[0].prompt, /\(fix round 1\)/);
    assert.match(second.prompts[1].prompt, /The Implementer addressed your findings/);
  });

  it("creates workers that are gone and gives a new reviewer the prior findings", async () => {
    const coordinator = setup();
    const first = makeEnv({ scripts: { reviewer: [{ status: "idle", text: "unsure about src/c.ts" }] } });
    await finished(await coordinator.start(qa(first.env)));
    assert.equal(coordinator.runs("ws1")[0].status, "needs_review");

    const second = makeEnv({ scripts: { implementer: [DONE], reviewer: [CHANGES("still broken")] } });
    await finished(await coordinator.runFixRound({ workspaceId: "ws1", triggerAgentId: "agent9", settings: SETTINGS, env: second.env }));
    const run = coordinator.runs("ws1")[0];
    assert.equal(run.status, "changes_requested");
    assert.deepEqual(second.created.map((c) => c.input.role), ["implementer", "reviewer"]);
    assert.match(second.prompts[1].prompt, /Findings from the previous review round:\nunsure about src\/c\.ts/);
    assert.equal(run.triggerAgentId, "agent9");
  });

  it("refuses when a missing worker's role cannot be resolved", async () => {
    const coordinator = setup();
    const first = makeEnv({ scripts: { reviewer: [CHANGES()] } });
    await finished(await coordinator.start(qa(first.env)));
    const second = makeEnv({ roles: { implementer: { error: "Implementer profile missing" } } });
    const result = await coordinator.runFixRound({ workspaceId: "ws1", triggerAgentId: null, settings: SETTINGS, env: second.env });
    assert.deepEqual([result.started, result.reason], [false, "Implementer profile missing"]);
    assert.equal(coordinator.isRunning("ws1"), false);
  });
});

describe("Git Ops handoff", () => {
  it("requires an approved run", async () => {
    const coordinator = setup();
    const { env } = makeEnv({ scripts: { reviewer: [CHANGES()] } });
    const none = await coordinator.handoffGitOps({ workspaceId: "ws1", triggerAgentId: null, instructions: null, settings: SETTINGS, env });
    assert.equal(none.started, false);
    await finished(await coordinator.start(qa(env)));
    const notApproved = await coordinator.handoffGitOps({ workspaceId: "ws1", triggerAgentId: null, instructions: null, settings: SETTINGS, env });
    assert.equal(notApproved.started, false);
    assert.match(notApproved.reason, /needs an approved pipeline run/);
  });

  it("starts the Git Ops worker only on request, with the approved summary and instructions", async () => {
    const coordinator = setup();
    const { env, created, prompts } = makeEnv({
      scripts: { implementer: [DONE], reviewer: [APPROVE], gitOps: [{ status: "idle", text: "git commit -m 'feat: toggle'\nDone." }] },
    });
    await finished(await coordinator.start(ship(env)));
    assert.ok(!created.some((c) => c.input.role === "gitOps"));
    const approved = coordinator.runs("ws1")[0];

    const result = await coordinator.handoffGitOps({
      workspaceId: "ws1",
      triggerAgentId: null,
      instructions: "commit only",
      settings: SETTINGS,
      env,
    });
    await finished(result);
    const run = coordinator.runs("ws1")[0];
    assert.equal(run.mode, "gitops");
    assert.equal(run.status, "completed");
    assert.equal(run.parentRunId, approved.runId);
    assert.match(run.summary, /git commit -m/);
    const prompt = prompts.at(-1).prompt;
    assert.match(prompt, /Instructions from the user:\ncommit only/);
    assert.match(prompt, /Never push, force-push, or open a pull request unless the instructions explicitly ask/);
    assert.match(prompt, /Review summary:\nAll checks pass\./);
    assert.match(prompt, /Task that was implemented:\nAdd a toggle/);
    assert.equal(created.at(-1).input.role, "gitOps");
  });

  it("defaults to a local commit without pushing when no instructions are given, and allows a retry", async () => {
    const coordinator = setup();
    const { env, prompts } = makeEnv({ scripts: { reviewer: [APPROVE], gitOps: [{ status: "error", error: "hook failed" }, DONE] } });
    await finished(await coordinator.start(qa(env)));
    await finished(await coordinator.handoffGitOps({ workspaceId: "ws1", triggerAgentId: null, instructions: "  ", settings: SETTINGS, env }));
    assert.equal(coordinator.runs("ws1")[0].status, "failed");
    assert.match(prompts.at(-1).prompt, /Do not push\./);
    // The approved run is still the latest non-Git Ops run, so the handoff can be retried.
    await finished(await coordinator.handoffGitOps({ workspaceId: "ws1", triggerAgentId: null, instructions: null, settings: SETTINGS, env }));
    assert.equal(coordinator.runs("ws1")[0].status, "completed");
  });
});

describe("history and updates", () => {
  it("keeps a bounded, newest-first history and notifies listeners", async () => {
    const coordinator = setup({ maxHistory: 3 });
    const events = [];
    const unsubscribe = coordinator.subscribe((workspaceId, runs) => events.push([workspaceId, runs.length]));
    for (let i = 0; i < 5; i++) {
      const { env } = makeEnv({ scripts: { reviewer: [APPROVE] } });
      await finished(await coordinator.start(qa(env)));
    }
    const runs = coordinator.runs("ws1");
    assert.deepEqual(runs.map((run) => run.runId), ["run5", "run4", "run3"]);
    assert.ok(events.length > 0);
    assert.ok(events.every(([workspaceId]) => workspaceId === "ws1"));
    unsubscribe();
    const count = events.length;
    const { env } = makeEnv({ scripts: { reviewer: [APPROVE] } });
    await finished(await coordinator.start(qa(env)));
    assert.equal(events.length, count);
    assert.deepEqual(Object.keys(coordinator.snapshot()), ["ws1"]);
    assert.deepEqual(coordinator.snapshot("other"), { other: [] });
  });

  it("writes metadata and cards in order", async () => {
    const coordinator = setup();
    const { env, metadata, cards } = makeEnv({ scripts: { implementer: [DONE, DONE], reviewer: [CHANGES(), APPROVE] } });
    await finished(await coordinator.start(ship(env)));
    await coordinator.dispose();
    const stages = metadata.map((m) => m.stage);
    assert.equal(stages[0], "implement");
    assert.equal(stages.at(-1), "done");
    assert.ok(stages.indexOf("fix") > stages.indexOf("qa"));
    assert.equal(cards.length, metadata.length);
    assert.equal(cards.at(-1).status, "approved");
  });

  it("survives failing sinks", async () => {
    const coordinator = setup();
    const { env } = makeEnv({ scripts: { reviewer: [APPROVE] } });
    env.writeMetadata = async () => {
      throw new Error("no entityMetadata");
    };
    env.publishCard = async () => {
      throw new Error("agent gone");
    };
    await finished(await coordinator.start(qa(env)));
    assert.equal(coordinator.runs("ws1")[0].status, "approved");
  });
});

describe("formatGitContext", () => {
  it("summarizes branch, diff, and a bounded status list", () => {
    const text = formatGitContext({ available: true, branch: "main", statusLines: ["?? a", " M b"], totalChanged: 5, shortstat: null });
    assert.match(text, /Branch: main/);
    assert.match(text, /no tracked changes/);
    assert.match(text, /5 entries/);
    assert.match(text, /\.\.\. 3 more/);
    assert.equal(formatGitContext({ available: false, branch: null, statusLines: [], totalChanged: 0, shortstat: null }), "Git: not available for this workspace.");
  });
});
