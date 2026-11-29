import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createVerifyCoordinator } from "../server/coordinator.ts";
import { verificationCardSchema } from "../shared/contracts.ts";
import {
  boundReason,
  buildFollowupPrompt,
  clipHead,
  clipTail,
  createFollowupTracker,
  FOLLOWUP_OUTPUT_MAX_CHARS,
  FOLLOWUP_REASON_MAX_CHARS,
  followupBlockFor,
  handleVerificationOutcome,
  isFollowupEligible,
} from "../shared/followup.ts";

const ON = { autoFollowupOnFailure: true, maxAutoFollowups: 2 };
const OFF = { autoFollowupOnFailure: false, maxAutoFollowups: 2 };
const IDLE = { status: "idle", archived: false, pendingPermissions: 0 };

const promptInput = (overrides = {}) => ({
  attempt: 1,
  maxAttempts: 2,
  status: "failed",
  command: "npm test",
  cwd: "/repo",
  exitCode: 1,
  diffSummary: "2 files changed, 3 insertions(+)",
  outputTail: "FAIL src/a.test.ts\nexpected 1 to be 2",
  ...overrides,
});

const outcome = (overrides = {}) => ({
  trigger: "auto",
  agentId: "agent1",
  ownsStatus: true,
  finalStatus: "failed",
  card: { command: "npm test", cwd: "/repo", exitCode: 1, diffSummary: null, outputTail: "boom" },
  ...overrides,
});

function fakeAgent(readiness = IDLE) {
  const sent = [];
  const state = { readiness, sendError: null, inspectError: null };
  return {
    sent,
    state,
    inspect: async () => {
      if (state.inspectError) throw state.inspectError;
      return state.readiness;
    },
    send: async (agentId, prompt) => {
      if (state.sendError) throw state.sendError;
      sent.push({ agentId, prompt });
    },
  };
}

/** Sets a streak of `count` with no follow-up turn pending, as after a consumed plugin turn. */
function setStreak(tracker, agentId, count) {
  tracker.reserve(agentId, count);
  tracker.onTurnStarted(agentId);
}

const depsFor = (agent, tracker = createFollowupTracker()) => ({ tracker, inspect: agent.inspect, send: agent.send, log: () => {} });

describe("buildFollowupPrompt", () => {
  it("includes attempt, status, command, cwd, exit code, diff, output, and the fix instruction", () => {
    const prompt = buildFollowupPrompt(promptInput());
    assert.match(prompt, /auto-followup 1\/2/);
    assert.match(prompt, /Status: failed/);
    assert.match(prompt, /Command: npm test/);
    assert.match(prompt, /Working directory: \/repo/);
    assert.match(prompt, /Exit code: 1/);
    assert.match(prompt, /Changes: 2 files changed/);
    assert.match(prompt, /expected 1 to be 2/);
    assert.match(prompt, /root cause/);
    assert.match(prompt, /Do not skip, disable, or weaken/);
  });

  it("describes timeouts and omits a missing exit code and diff", () => {
    const prompt = buildFollowupPrompt(promptInput({ status: "timed_out", exitCode: null, diffSummary: null }));
    assert.match(prompt, /timed out/);
    assert.match(prompt, /Status: timed out/);
    assert.doesNotMatch(prompt, /Exit code/);
    assert.doesNotMatch(prompt, /Changes:/);
    assert.match(prompt, /did not finish in time/);
  });

  it("keeps exit code 0 and notes empty output", () => {
    const prompt = buildFollowupPrompt(promptInput({ exitCode: 0, outputTail: "  \n" }));
    assert.match(prompt, /Exit code: 0/);
    assert.match(prompt, /produced no output/);
  });

  it("stays bounded with huge inputs and keeps the end of the output", () => {
    const prompt = buildFollowupPrompt(
      promptInput({
        command: "c".repeat(10_000),
        cwd: "/d".repeat(10_000),
        diffSummary: "x".repeat(10_000),
        outputTail: "a".repeat(50_000) + "LAST LINE",
      }),
    );
    assert.ok(prompt.length < FOLLOWUP_OUTPUT_MAX_CHARS + 2500, `${prompt.length}`);
    assert.match(prompt, /LAST LINE/);
  });

  it("uses a fence longer than any backtick run in the output", () => {
    const prompt = buildFollowupPrompt(promptInput({ outputTail: "before\n````\ninside\n````\nafter" }));
    assert.match(prompt, /^`````$/m);
  });

  it("clips without breaking surrogate pairs", () => {
    assert.equal(clipHead("abc", 5), "abc");
    assert.equal(clipHead("abcdefgh", 6), "abc...");
    assert.equal(clipTail("abcdefgh", 6), "...fgh");
    assert.doesNotMatch(clipHead("😀".repeat(10), 8), /[\ud800-\udbff]$/);
    assert.doesNotMatch(clipTail("😀".repeat(10), 8), /^\.\.\.[\udc00-\udfff]/);
    assert.ok(boundReason("r".repeat(1000)).length <= FOLLOWUP_REASON_MAX_CHARS);
    assert.equal(boundReason("  a\n\n b  "), "a b");
  });
});

describe("isFollowupEligible", () => {
  const base = { settings: ON, trigger: "auto", agentId: "a", ownsStatus: true, finalStatus: "failed" };
  it("requires every condition", () => {
    assert.equal(isFollowupEligible(base), true);
    assert.equal(isFollowupEligible({ ...base, finalStatus: "timed_out" }), true);
    assert.equal(isFollowupEligible({ ...base, settings: OFF }), false);
    assert.equal(isFollowupEligible({ ...base, trigger: "manual" }), false);
    assert.equal(isFollowupEligible({ ...base, agentId: null }), false);
    assert.equal(isFollowupEligible({ ...base, ownsStatus: false }), false);
    for (const status of ["passed", "error", "running"]) {
      assert.equal(isFollowupEligible({ ...base, finalStatus: status }), false, status);
    }
  });
});

describe("followupBlockFor", () => {
  it("allows idle and error agents", () => {
    assert.equal(followupBlockFor(IDLE), null);
    assert.equal(followupBlockFor({ ...IDLE, status: "error" }), null);
  });
  it("blocks missing, archived, closed, busy, and permission-waiting agents", () => {
    assert.deepEqual(followupBlockFor(null), { reason: "Agent not found.", busy: false });
    assert.equal(followupBlockFor({ ...IDLE, archived: true }).busy, false);
    assert.equal(followupBlockFor({ ...IDLE, status: "closed" }).busy, false);
    assert.equal(followupBlockFor({ ...IDLE, status: "running" }).busy, true);
    assert.equal(followupBlockFor({ ...IDLE, status: "initializing" }).busy, true);
    assert.equal(followupBlockFor({ ...IDLE, pendingPermissions: 1 }).busy, false);
  });
});

describe("followup tracker", () => {
  it("keeps the streak across a plugin turn and resets it on a user turn", () => {
    const tracker = createFollowupTracker();
    tracker.reserve("a", 1);
    tracker.onTurnStarted("a");
    assert.equal(tracker.count("a"), 1, "plugin turn keeps the streak");
    assert.equal(tracker.isPending("a"), false, "flag consumed");
    tracker.onTurnStarted("a");
    assert.equal(tracker.count("a"), 0, "user turn resets");
  });

  it("resets on canceled or failed turns and ignores completed ones", () => {
    const tracker = createFollowupTracker();
    tracker.reserve("a", 2);
    tracker.onTurnEnded("a", "completed");
    assert.equal(tracker.count("a"), 2);
    assert.equal(tracker.isPending("a"), true);
    tracker.onTurnEnded("a", "canceled");
    assert.equal(tracker.count("a"), 0);
    assert.equal(tracker.isPending("a"), false);
    tracker.reserve("a", 1);
    tracker.onTurnEnded("a", "failed");
    assert.equal(tracker.count("a"), 0);
  });

  it("forgets archived or closed agents and clears everything", () => {
    const tracker = createFollowupTracker();
    tracker.reserve("a", 1);
    tracker.reserve("b", 1);
    tracker.forget("a");
    assert.equal(tracker.count("a"), 0);
    assert.equal(tracker.isPending("a"), false);
    assert.equal(tracker.size(), 1);
    tracker.clear();
    assert.equal(tracker.size(), 0);
  });

  it("tracks agents independently", () => {
    const tracker = createFollowupTracker();
    tracker.reserve("a", 2);
    tracker.onTurnStarted("b");
    assert.equal(tracker.count("a"), 2);
  });
});

describe("handleVerificationOutcome", () => {
  it("sends a prompt and records the attempt", async () => {
    const agent = fakeAgent();
    const deps = depsFor(agent);
    const state = await handleVerificationOutcome(outcome(), ON, deps);
    assert.deepEqual(state, { status: "sent", attempt: 1, maxAttempts: 2 });
    assert.equal(agent.sent.length, 1);
    assert.equal(agent.sent[0].agentId, "agent1");
    assert.match(agent.sent[0].prompt, /auto-followup 1\/2/);
    assert.equal(deps.tracker.count("agent1"), 1);
    assert.equal(deps.tracker.isPending("agent1"), true);
  });

  it("increments across plugin turns and stops at the limit", async () => {
    const agent = fakeAgent();
    const deps = depsFor(agent);
    assert.equal((await handleVerificationOutcome(outcome(), ON, deps)).attempt, 1);
    deps.tracker.onTurnStarted("agent1");
    const second = await handleVerificationOutcome(outcome({ finalStatus: "timed_out" }), ON, deps);
    assert.deepEqual(second, { status: "sent", attempt: 2, maxAttempts: 2 });
    assert.match(agent.sent[1].prompt, /auto-followup 2\/2/);
    deps.tracker.onTurnStarted("agent1");
    const third = await handleVerificationOutcome(outcome(), ON, deps);
    assert.deepEqual(third, { status: "limit_reached", attempt: 2, maxAttempts: 2 });
    assert.equal(agent.sent.length, 2);
  });

  it("applies a lowered limit to an existing streak", async () => {
    const agent = fakeAgent();
    const deps = depsFor(agent);
    setStreak(deps.tracker, "agent1", 3);
    const state = await handleVerificationOutcome(outcome(), { autoFollowupOnFailure: true, maxAutoFollowups: 1 }, deps);
    assert.deepEqual(state, { status: "limit_reached", attempt: 3, maxAttempts: 1 });
  });

  it("resets the streak on a pass, whatever the trigger or setting", async () => {
    const deps = depsFor(fakeAgent());
    setStreak(deps.tracker, "agent1", 2);
    assert.equal(await handleVerificationOutcome(outcome({ finalStatus: "passed", trigger: "manual" }), OFF, deps), null);
    assert.equal(deps.tracker.count("agent1"), 0);
  });

  it("does nothing for manual runs, errors, disabled setting, no agent, or lost ownership", async () => {
    const agent = fakeAgent();
    const deps = depsFor(agent);
    setStreak(deps.tracker, "agent1", 1);
    const cases = [
      [outcome({ trigger: "manual" }), ON],
      [outcome({ finalStatus: "error" }), ON],
      [outcome(), OFF],
      [outcome({ agentId: null }), ON],
      [outcome({ ownsStatus: false }), ON],
      [outcome({ ownsStatus: false, finalStatus: "passed" }), ON],
    ];
    for (const [input, settings] of cases) {
      assert.equal(await handleVerificationOutcome(input, settings, deps), null);
    }
    assert.equal(agent.sent.length, 0);
    assert.equal(deps.tracker.count("agent1"), 1, "streak untouched");
  });

  it("skips busy agents and resets their streak", async () => {
    const agent = fakeAgent({ ...IDLE, status: "running" });
    const deps = depsFor(agent);
    setStreak(deps.tracker, "agent1", 1);
    const state = await handleVerificationOutcome(outcome(), ON, deps);
    assert.deepEqual(state, { status: "skipped", attempt: 1, maxAttempts: 2, reason: "Agent already started another turn." });
    assert.equal(deps.tracker.count("agent1"), 0);
    assert.equal(agent.sent.length, 0);
  });

  it("skips archived, missing, closed, or permission-waiting agents and keeps their streak", async () => {
    for (const readiness of [null, { ...IDLE, archived: true }, { ...IDLE, status: "closed" }, { ...IDLE, pendingPermissions: 2 }]) {
      const agent = fakeAgent(readiness);
      const deps = depsFor(agent);
      setStreak(deps.tracker, "agent1", 1);
      const state = await handleVerificationOutcome(outcome(), ON, deps);
      assert.equal(state.status, "skipped");
      assert.ok(state.reason);
      assert.equal(deps.tracker.count("agent1"), 1);
      assert.equal(deps.tracker.isPending("agent1"), false);
      assert.equal(agent.sent.length, 0);
    }
  });

  it("skips when the agent state cannot be read", async () => {
    const agent = fakeAgent();
    agent.state.inspectError = new Error("socket closed");
    const state = await handleVerificationOutcome(outcome(), ON, depsFor(agent));
    assert.equal(state.status, "skipped");
    assert.match(state.reason, /socket closed/);
  });

  it("rolls back the pending flag on send errors and bounds the reason", async () => {
    const agent = fakeAgent();
    agent.state.sendError = new Error("x".repeat(1000));
    const deps = depsFor(agent);
    const state = await handleVerificationOutcome(outcome(), ON, deps);
    assert.equal(state.status, "error");
    assert.equal(state.attempt, 0);
    assert.ok(state.reason.length <= FOLLOWUP_REASON_MAX_CHARS);
    assert.equal(deps.tracker.isPending("agent1"), false);
    assert.equal(deps.tracker.count("agent1"), 0);
  });

  it("marks the turn pending before send resolves", async () => {
    const tracker = createFollowupTracker();
    let pendingDuringSend = null;
    await handleVerificationOutcome(outcome(), ON, {
      tracker,
      inspect: async () => IDLE,
      send: async () => {
        pendingDuringSend = tracker.isPending("agent1");
        // The follow-up turn starts before send() resolves.
        tracker.onTurnStarted("agent1");
      },
    });
    assert.equal(pendingDuringSend, true);
    assert.equal(tracker.count("agent1"), 1, "early turn start does not reset the streak");
    assert.equal(tracker.isPending("agent1"), false);
  });

  it("drops the follow-up when ownership is lost while reading the agent", async () => {
    const agent = fakeAgent();
    let current = true;
    const deps = depsFor(agent);
    deps.inspect = async () => {
      current = false;
      return IDLE;
    };
    const state = await handleVerificationOutcome(outcome({ isCurrent: () => current }), ON, deps);
    assert.equal(state, null);
    assert.equal(agent.sent.length, 0);
  });
});

// ---------------------------------------------------------------------------------------------
// Coordinator integration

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

function deferred() {
  let resolve;
  const promise = new Promise((r) => (resolve = r));
  return { promise, resolve };
}

function harness(execImpl, { settings = ON, readiness = IDLE } = {}) {
  let ids = 0;
  const coordinator = createVerifyCoordinator({
    exec: execImpl,
    diffSummary: async () => "1 file changed",
    formatOutput: (raw, alreadyTruncated) => ({ text: raw.trim(), truncated: alreadyTruncated }),
    newRunId: () => `run${++ids}`,
    log: () => {},
  });
  const agent = fakeAgent(readiness);
  const tracker = createFollowupTracker();
  const cards = [];
  const sink = {
    appendCard: async (runId, card) => void cards.push({ runId, ...card }),
    writeMetadata: async () => {},
  };
  const request = (overrides = {}) => ({
    workspaceId: "ws1",
    agentId: "agent1",
    trigger: "auto",
    timeoutMs: 1000,
    sink,
    plan: async () => ({ kind: "run", command: "npm test", commandSource: "detected", cwd: "/repo" }),
    onFinished: (o) => handleVerificationOutcome(o, settings, { tracker, inspect: agent.inspect, send: agent.send, log: () => {} }),
    ...overrides,
  });
  return { coordinator, agent, tracker, cards, request };
}

describe("coordinator auto-followup", () => {
  it("sends a follow-up after an automatic failure and updates the same card", async () => {
    const h = harness(async () => okResult({ exitCode: 1, output: "assertion failed" }));
    await (await h.coordinator.start(h.request())).done;
    assert.equal(h.agent.sent.length, 1);
    assert.match(h.agent.sent[0].prompt, /assertion failed/);
    assert.match(h.agent.sent[0].prompt, /Changes: 1 file changed/);
    assert.deepEqual(h.cards.map((c) => [c.runId, c.status, c.followup?.status]), [
      ["run1", "running", undefined],
      ["run1", "failed", undefined],
      ["run1", "failed", "sent"],
    ]);
    const last = h.cards.at(-1);
    assert.deepEqual(last.followup, { status: "sent", attempt: 1, maxAttempts: 2 });
    const { runId: _runId, ...card } = last;
    assert.equal(verificationCardSchema.safeParse(card).success, true);
  });

  it("sends a follow-up after an automatic timeout", async () => {
    const h = harness(async () => okResult({ exitCode: null, timedOut: true, output: "slow" }));
    await (await h.coordinator.start(h.request())).done;
    assert.equal(h.agent.sent.length, 1);
    assert.match(h.agent.sent[0].prompt, /timed out/);
    assert.equal(h.cards.at(-1).followup.status, "sent");
  });

  it("never follows up on manual runs", async () => {
    const h = harness(async () => okResult({ exitCode: 1 }));
    await (await h.coordinator.start(h.request({ trigger: "manual" }))).done;
    assert.equal(h.agent.sent.length, 0);
    assert.ok(h.cards.every((c) => c.followup === undefined));
    assert.equal(h.cards.length, 2);
  });

  it("never follows up on spawn errors or aborted runs", async () => {
    const spawn = harness(async () => {
      throw new Error("spawn failed");
    });
    await (await spawn.coordinator.start(spawn.request())).done;
    assert.equal(spawn.cards.at(-1).status, "error");
    assert.equal(spawn.agent.sent.length, 0);

    const aborted = harness(async () => okResult({ exitCode: null, aborted: true }));
    await (await aborted.coordinator.start(aborted.request())).done;
    assert.equal(aborted.cards.at(-1).status, "error");
    assert.equal(aborted.agent.sent.length, 0);
  });

  it("never follows up on a superseded run", async () => {
    const gates = [];
    const exec = ({ signal }) => {
      const gate = deferred();
      gates.push(gate);
      signal.addEventListener("abort", () => gate.resolve(okResult({ exitCode: 1, output: "old failure" })), { once: true });
      return gate.promise;
    };
    const h = harness(exec);
    const first = await h.coordinator.start(h.request());
    await new Promise((r) => setImmediate(r));
    const second = await h.coordinator.start(h.request({ trigger: "manual" }));
    await first.done;
    gates[1].resolve(okResult());
    await second.done;
    assert.equal(h.agent.sent.length, 0);
    assert.ok(h.cards.filter((c) => c.runId === "run1").every((c) => c.followup === undefined));
  });

  it("skips busy agents and records why on the card", async () => {
    const h = harness(async () => okResult({ exitCode: 1 }), { readiness: { ...IDLE, status: "running" } });
    await (await h.coordinator.start(h.request())).done;
    assert.equal(h.agent.sent.length, 0);
    assert.deepEqual(h.cards.at(-1).followup, {
      status: "skipped",
      attempt: 0,
      maxAttempts: 2,
      reason: "Agent already started another turn.",
    });
  });

  it("skips archived agents", async () => {
    const h = harness(async () => okResult({ exitCode: 1 }), { readiness: { ...IDLE, archived: true } });
    await (await h.coordinator.start(h.request())).done;
    assert.equal(h.agent.sent.length, 0);
    assert.equal(h.cards.at(-1).followup.status, "skipped");
    assert.equal(h.cards.at(-1).followup.reason, "Agent is archived.");
  });

  it("reports the limit on the card and resets after a pass", async () => {
    let exitCode = 1;
    const h = harness(async () => okResult({ exitCode }), { settings: { autoFollowupOnFailure: true, maxAutoFollowups: 1 } });
    await (await h.coordinator.start(h.request())).done;
    h.tracker.onTurnStarted("agent1");
    await (await h.coordinator.start(h.request())).done;
    assert.deepEqual(h.cards.at(-1).followup, { status: "limit_reached", attempt: 1, maxAttempts: 1 });
    exitCode = 0;
    await (await h.coordinator.start(h.request())).done;
    assert.equal(h.cards.at(-1).followup, undefined);
    assert.equal(h.tracker.count("agent1"), 0);
  });

  it("records send failures on the card", async () => {
    const h = harness(async () => okResult({ exitCode: 1 }));
    h.agent.state.sendError = new Error("agent offline");
    await (await h.coordinator.start(h.request())).done;
    assert.deepEqual(h.cards.at(-1).followup, { status: "error", attempt: 0, maxAttempts: 2, reason: "agent offline" });
    assert.equal(h.tracker.isPending("agent1"), false);
  });

  it("does not follow up when the setting is off", async () => {
    const h = harness(async () => okResult({ exitCode: 1 }), { settings: OFF });
    await (await h.coordinator.start(h.request())).done;
    assert.equal(h.agent.sent.length, 0);
    assert.equal(h.cards.length, 2);
  });

  it("survives a throwing outcome handler", async () => {
    const h = harness(async () => okResult({ exitCode: 1 }));
    const result = await h.coordinator.start(
      h.request({
        onFinished: async () => {
          throw new Error("boom");
        },
      }),
    );
    await result.done;
    assert.equal(h.cards.at(-1).status, "failed");
    assert.equal(h.cards.length, 2);
  });

  it("frees the workspace before the follow-up so a new run never waits on the agent", async () => {
    const h = harness(async () => okResult({ exitCode: 1 }));
    const sendGate = deferred();
    const first = await h.coordinator.start(
      h.request({
        onFinished: async () => {
          await sendGate.promise;
          return null;
        },
      }),
    );
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    assert.equal(h.coordinator.isRunning("ws1"), false);
    const second = await h.coordinator.start(h.request({ trigger: "manual", onFinished: undefined }));
    assert.equal(second.started, true);
    await second.done;
    sendGate.resolve();
    await first.done;
  });

  it("does not append a follow-up card after dispose", async () => {
    const h = harness(async () => okResult({ exitCode: 1 }));
    const sendGate = deferred();
    const result = await h.coordinator.start(
      h.request({
        onFinished: async () => {
          await sendGate.promise;
          return { status: "sent", attempt: 1, maxAttempts: 2 };
        },
      }),
    );
    await new Promise((r) => setImmediate(r));
    const disposing = h.coordinator.dispose();
    sendGate.resolve();
    await disposing;
    await result.done;
    assert.ok(h.cards.every((c) => c.followup === undefined));
  });
});

// ---------------------------------------------------------------------------------------------
// Lifecycle races

/** An agent whose inspect() and send() resolve when the test says so. */
function gatedAgent() {
  const sent = [];
  const inspects = [];
  const sends = [];
  return {
    sent,
    inspects,
    sends,
    inspect: () => {
      const gate = deferred();
      inspects.push(gate);
      return gate.promise;
    },
    send: (agentId, prompt) => {
      const gate = deferred();
      sends.push(gate);
      return gate.promise.then((error) => {
        if (error) throw error;
        sent.push({ agentId, prompt });
      });
    },
  };
}

const flush = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
};

describe("follow-up lifecycle races", () => {
  it("tracker epochs advance on every reset and are dropped on forget and clear", () => {
    const tracker = createFollowupTracker();
    assert.equal(tracker.epoch("a"), 0);
    tracker.onTurnStarted("a");
    assert.equal(tracker.size(), 0, "uncaptured agents get no epoch entry");
    const e1 = tracker.captureEpoch("a");
    assert.equal(tracker.captureEpoch("a"), e1, "capture is stable");
    tracker.reserve("a", 1);
    tracker.onTurnStarted("a");
    assert.equal(tracker.epoch("a"), e1, "plugin turn keeps the epoch");
    for (const reset of [
      () => tracker.onTurnStarted("a"),
      () => tracker.onTurnEnded("a", "canceled"),
      () => tracker.onTurnEnded("a", "failed"),
      () => tracker.resetStreak("a"),
      () => tracker.forget("a"),
      () => tracker.clear(),
    ]) {
      const before = tracker.captureEpoch("a");
      reset();
      assert.notEqual(tracker.epoch("a"), before);
    }
    tracker.onTurnEnded("a", "completed");
    const e2 = tracker.captureEpoch("a");
    tracker.onTurnEnded("a", "completed");
    assert.equal(tracker.epoch("a"), e2, "completed turns keep the epoch");
  });

  for (const [name, reset] of [
    ["a user turn", (t) => t.onTurnStarted("agent1")],
    ["a canceled turn", (t) => t.onTurnEnded("agent1", "canceled")],
    ["a pass", (t) => t.resetStreak("agent1")],
    ["archive", (t) => t.forget("agent1")],
  ]) {
    it(`${name} during inspect() invalidates the pending follow-up`, async () => {
      const agent = gatedAgent();
      const tracker = createFollowupTracker();
      setStreak(tracker, "agent1", 1);
      const pending = handleVerificationOutcome(outcome(), ON, { tracker, inspect: agent.inspect, send: agent.send });
      await flush();
      assert.equal(agent.inspects.length, 1);
      reset(tracker);
      agent.inspects[0].resolve(IDLE);
      assert.equal(await pending, null);
      assert.equal(agent.sends.length, 0, "no send");
      assert.equal(tracker.count("agent1"), 0, "reset stands");
      assert.equal(tracker.isPending("agent1"), false);
    });
  }

  it("a user turn that started and ended while the command ran invalidates the follow-up", async () => {
    const agent = fakeAgent();
    const tracker = createFollowupTracker();
    const epoch = tracker.captureEpoch("agent1");
    tracker.onTurnStarted("agent1");
    const state = await handleVerificationOutcome(outcome({ epoch }), ON, { tracker, inspect: agent.inspect, send: agent.send });
    assert.equal(state, null);
    assert.equal(agent.sent.length, 0);
  });

  for (const [name, reset] of [
    ["cancel", (t) => t.onTurnEnded("agent1", "canceled")],
    ["archive", (t) => t.forget("agent1")],
    ["pass", (t) => t.resetStreak("agent1")],
    ["user turn", (t) => t.onTurnStarted("agent1")],
  ]) {
    it(`${name} during send() is not overwritten when send() resolves`, async () => {
      const agent = gatedAgent();
      const tracker = createFollowupTracker();
      const pending = handleVerificationOutcome(outcome(), ON, { tracker, inspect: agent.inspect, send: agent.send });
      await flush();
      agent.inspects[0].resolve(IDLE);
      await flush();
      assert.equal(agent.sends.length, 1);
      assert.equal(tracker.count("agent1"), 1, "attempt reserved before send resolves");
      // The follow-up's own turn starts first and consumes the flag; the reset then lands on top.
      tracker.onTurnStarted("agent1");
      reset(tracker);
      const countAfterReset = tracker.count("agent1");
      const pendingAfterReset = tracker.isPending("agent1");
      agent.sends[0].resolve();
      assert.deepEqual(await pending, { status: "sent", attempt: 1, maxAttempts: 2 });
      assert.equal(tracker.count("agent1"), countAfterReset);
      assert.equal(tracker.count("agent1"), 0);
      assert.equal(tracker.isPending("agent1"), pendingAfterReset);
    });
  }

  it("overlapping failures while the first send() is in flight do not exceed maxAutoFollowups: 1", async () => {
    const agent = gatedAgent();
    const tracker = createFollowupTracker();
    const settings = { autoFollowupOnFailure: true, maxAutoFollowups: 1 };
    const deps = { tracker, inspect: agent.inspect, send: agent.send };
    const first = handleVerificationOutcome(outcome(), settings, deps);
    await flush();
    agent.inspects[0].resolve(IDLE);
    await flush();
    assert.equal(agent.sends.length, 1);
    const second = await handleVerificationOutcome(outcome(), settings, deps);
    assert.deepEqual(second, { status: "limit_reached", attempt: 1, maxAttempts: 1 });
    agent.sends[0].resolve();
    assert.equal((await first).status, "sent");
    assert.equal(agent.sent.length, 1);
    assert.equal(tracker.count("agent1"), 1);
  });

  it("overlapping failures that both pass inspect() reserve one attempt each within the limit", async () => {
    const agent = gatedAgent();
    const tracker = createFollowupTracker();
    const deps = { tracker, inspect: agent.inspect, send: agent.send };
    const a = handleVerificationOutcome(outcome(), { autoFollowupOnFailure: true, maxAutoFollowups: 1 }, deps);
    const b = handleVerificationOutcome(outcome(), { autoFollowupOnFailure: true, maxAutoFollowups: 1 }, deps);
    await flush();
    assert.equal(agent.inspects.length, 2);
    agent.inspects[0].resolve(IDLE);
    agent.inspects[1].resolve(IDLE);
    await flush();
    assert.equal(agent.sends.length, 1, "only one send");
    agent.sends[0].resolve();
    const results = await Promise.all([a, b]);
    assert.deepEqual(results.map((r) => r.status).sort(), ["limit_reached", "sent"]);
  });

  it("a failed send() rolls back its reservation when nothing changed", async () => {
    const agent = gatedAgent();
    const tracker = createFollowupTracker();
    setStreak(tracker, "agent1", 1);
    const pending = handleVerificationOutcome(outcome(), ON, { tracker, inspect: agent.inspect, send: agent.send });
    await flush();
    agent.inspects[0].resolve(IDLE);
    await flush();
    assert.equal(tracker.count("agent1"), 2);
    assert.equal(tracker.isPending("agent1"), true);
    agent.sends[0].resolve(new Error("offline"));
    assert.deepEqual(await pending, { status: "error", attempt: 1, maxAttempts: 2, reason: "offline" });
    assert.equal(tracker.count("agent1"), 1, "back to the count before the reservation");
    assert.equal(tracker.isPending("agent1"), false);
  });

  for (const [name, change, expected] of [
    // The first turn while our flag is set is the follow-up's own; the second is the user's.
    ["a user turn", (t) => (t.onTurnStarted("agent1"), t.onTurnStarted("agent1")), { count: 0, pending: false }],
    ["a cancel", (t) => t.onTurnEnded("agent1", "canceled"), { count: 0, pending: false }],
    ["a pass", (t) => t.resetStreak("agent1"), { count: 0, pending: true }],
    ["an archive", (t) => t.forget("agent1"), { count: 0, pending: false }],
  ]) {
    it(`a failed send() does not clobber state after ${name} during send()`, async () => {
      const agent = gatedAgent();
      const tracker = createFollowupTracker();
      setStreak(tracker, "agent1", 1);
      const pending = handleVerificationOutcome(outcome(), ON, { tracker, inspect: agent.inspect, send: agent.send });
      await flush();
      agent.inspects[0].resolve(IDLE);
      await flush();
      change(tracker);
      const snapshot = { count: tracker.count("agent1"), pending: tracker.isPending("agent1") };
      agent.sends[0].resolve(new Error("offline"));
      assert.equal((await pending).status, "error");
      assert.deepEqual({ count: tracker.count("agent1"), pending: tracker.isPending("agent1") }, snapshot);
      assert.deepEqual(snapshot, expected);
    });
  }

  it("a failed send() does not roll back a newer reservation", () => {
    const tracker = createFollowupTracker();
    const epoch = tracker.captureEpoch("a");
    tracker.reserve("a", 1);
    tracker.reserve("a", 2);
    assert.equal(tracker.release("a", epoch, 1), false);
    assert.equal(tracker.count("a"), 2);
    assert.equal(tracker.release("a", epoch, 2), true);
    assert.equal(tracker.count("a"), 1);
  });
});

describe("epoch captured before the settings read", () => {
  /**
   * Mirrors the `agent.turn.after` hook: capture the epoch (now, or after the await when
   * `captureEarly` is false), await a settings read, then start an automatic run.
   */
  async function completedTurnHook({ captureEarly }) {
    const h = harness(async () => okResult({ exitCode: 1, output: "stale failure" }));
    const settingsGate = deferred();
    const readSettings = () => settingsGate.promise;

    const hook = (async () => {
      const early = captureEarly ? h.tracker.captureEpoch("agent1") : undefined;
      const settings = await readSettings();
      const epoch = early ?? h.tracker.captureEpoch("agent1");
      const result = await h.coordinator.start(
        h.request({
          onFinished: (o) =>
            handleVerificationOutcome({ ...o, epoch }, settings, {
              tracker: h.tracker,
              inspect: h.agent.inspect,
              send: h.agent.send,
              log: () => {},
            }),
        }),
      );
      await result.done;
    })();

    await flush();
    // A newer user turn starts and is canceled while settings load; the agent is idle again.
    h.tracker.onTurnStarted("agent1");
    h.tracker.onTurnEnded("agent1", "canceled");
    settingsGate.resolve(ON);
    await hook;
    return h;
  }

  it("drops the stale follow-up when a newer turn starts and cancels during the settings read", async () => {
    const h = await completedTurnHook({ captureEarly: true });
    assert.equal(h.agent.sent.length, 0, "no stale prompt");
    assert.equal(h.cards.at(-1).status, "failed");
    assert.equal(h.cards.at(-1).followup, undefined, "card left alone");
    assert.equal(h.tracker.count("agent1"), 0);
    assert.equal(h.tracker.isPending("agent1"), false);
  });

  it("would send the stale follow-up if the epoch were captured after the settings read", async () => {
    const h = await completedTurnHook({ captureEarly: false });
    assert.equal(h.agent.sent.length, 1, "documents the race the early capture prevents");
  });
});
