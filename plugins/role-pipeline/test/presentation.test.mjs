import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { availableActions, elapsedMs, formatDuration, pipelineSteps, roundLabel, workspaceBadgeFor } from "../shared/presentation.ts";

const run = (overrides = {}) => ({
  runId: "r",
  workspaceId: "ws",
  mode: "ship",
  status: "running",
  stage: "implement",
  task: "t",
  fixRound: 0,
  maxFixRounds: 2,
  verdict: null,
  summary: null,
  message: null,
  workers: [],
  attentionAgentId: null,
  unresolvedWorkerId: null,
  triggerAgentId: null,
  parentRunId: null,
  startedAt: "2026-11-28T00:00:00.000Z",
  updatedAt: "2026-11-28T00:00:00.000Z",
  finishedAt: null,
  ...overrides,
});

const states = (r) => Object.fromEntries(pipelineSteps(r).map((step) => [step.key, step.state]));

describe("pipelineSteps", () => {
  it("tracks a running ship run", () => {
    assert.deepEqual(states(run()), { implement: "active", qa: "pending", fix: "pending", ready: "pending" });
    assert.deepEqual(states(run({ stage: "qa" })), { implement: "done", qa: "active", fix: "pending", ready: "pending" });
    assert.deepEqual(states(run({ stage: "fix", fixRound: 1 })), { implement: "done", qa: "done", fix: "active", ready: "pending" });
  });

  it("shows approval with or without fixes", () => {
    assert.deepEqual(states(run({ status: "approved", stage: "done" })), { implement: "done", qa: "done", fix: "skipped", ready: "done" });
    assert.deepEqual(states(run({ status: "approved", stage: "done", fixRound: 1 })), { implement: "done", qa: "done", fix: "done", ready: "done" });
  });

  it("skips Implement for QA runs and waits at Fix after changes", () => {
    assert.deepEqual(states(run({ mode: "qa", stage: "qa" })), { implement: "skipped", qa: "active", fix: "pending", ready: "pending" });
    assert.deepEqual(states(run({ mode: "qa", status: "changes_requested", stage: "done" })), {
      implement: "skipped",
      qa: "done",
      fix: "pending",
      ready: "pending",
    });
  });

  it("marks where a stopped run stopped", () => {
    assert.deepEqual(states(run({ status: "failed", stage: "qa" })), { implement: "done", qa: "blocked", fix: "pending", ready: "pending" });
    assert.deepEqual(states(run({ status: "paused_attention", stage: "implement" })).implement, "blocked");
    assert.deepEqual(states(run({ mode: "gitops", status: "failed", stage: "gitops" })).ready, "blocked");
  });
});

describe("labels", () => {
  it("formats durations", () => {
    assert.equal(formatDuration(null), null);
    assert.equal(formatDuration(4_400), "4s");
    assert.equal(formatDuration(125_000), "2m 5s");
    assert.equal(formatDuration(3_720_000), "1h 2m");
  });

  it("computes elapsed time from start to finish or now", () => {
    assert.equal(elapsedMs(run({ finishedAt: "2026-11-28T00:00:10.000Z" }), 0), 10_000);
    assert.equal(elapsedMs(run(), Date.parse("2026-11-28T00:00:03.000Z")), 3000);
  });

  it("labels rounds", () => {
    assert.equal(roundLabel(run({ fixRound: 1 })), "Round 1 of 2");
    assert.equal(roundLabel(run({ mode: "qa" })), null);
    assert.equal(roundLabel(run({ mode: "fix", fixRound: 3 })), "Fix round 3");
  });

  it("builds workspace badges", () => {
    assert.deepEqual(workspaceBadgeFor(run({ stage: "qa" })), { label: "QA…", tone: "info", icon: "Workflow" });
    assert.equal(workspaceBadgeFor(run({ status: "approved" })).label, "Ready");
    assert.equal(workspaceBadgeFor(run({ status: "approved" })).tone, "success");
    assert.equal(workspaceBadgeFor(run({ status: "failed" })).tone, "danger");
  });
});

describe("availableActions", () => {
  it("offers the right buttons for each state", () => {
    assert.deepEqual(availableActions(null, null), {
      canStart: true,
      canCancel: false,
      canFix: false,
      canHandOff: false,
      attention: null,
      unresolved: null,
    });
    const running = run();
    assert.equal(availableActions(running, running).canCancel, true);
    assert.equal(availableActions(running, running).canStart, false);
    const changes = run({ status: "changes_requested" });
    assert.equal(availableActions(changes, changes).canFix, true);
    const approved = run({ status: "approved" });
    assert.equal(availableActions(approved, approved).canHandOff, true);
    const gitOpsDone = run({ mode: "gitops", status: "completed" });
    assert.equal(availableActions(gitOpsDone, approved).canHandOff, true);
    const paused = run({ status: "paused_attention", attentionAgentId: "a1" });
    assert.equal(availableActions(paused, paused).attention, "a1");
    assert.equal(availableActions(paused, paused).canCancel, true, "a paused run still holds the workspace");
    assert.equal(availableActions(paused, paused).canStart, false);
    const locked = run({ status: "cancelled", unresolvedWorkerId: "w1" });
    const lockedActions = availableActions(locked, locked);
    assert.deepEqual([lockedActions.unresolved, lockedActions.canStart, lockedActions.canCancel], ["w1", false, true]);
    assert.equal(availableActions(run({ status: "approved", unresolvedWorkerId: "w1" }), null).canHandOff, false);
    assert.equal(workspaceBadgeFor(locked).label, "Locked");
  });
});
