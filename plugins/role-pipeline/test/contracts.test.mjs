import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CARD_MAX_BYTES,
  CardBudgetError,
  cardByteLength,
  MAX_CARD_WORKERS,
  MAX_PROFILE_NAME_CHARS,
  compactStatusFor,
  fitCardToByteBudget,
  keepHead,
  MAX_SUMMARY_CHARS,
  MAX_TASK_CHARS,
  pipelineCardSchema,
  pipelineRunSchema,
  startPipelineRpc,
  utf8ByteLength,
} from "../shared/contracts.ts";

const run = (overrides = {}) => ({
  runId: "run1",
  workspaceId: "ws1",
  mode: "ship",
  status: "changes_requested",
  stage: "done",
  task: "Add a toggle",
  fixRound: 1,
  maxFixRounds: 2,
  verdict: "changes_requested",
  summary: "src/a.ts: missing null check",
  message: "The reviewer requested changes.",
  workers: [
    { role: "implementer", agentId: "a1", profileId: "impl", profileName: "Implementer" },
    { role: "reviewer", agentId: "a2", profileId: "qa", profileName: "Reviewer & QA" },
  ],
  attentionAgentId: null,
  unresolvedWorkerId: null,
  triggerAgentId: "agent1",
  parentRunId: null,
  startedAt: "2026-11-28T00:00:00.000Z",
  updatedAt: "2026-11-28T00:01:00.000Z",
  finishedAt: "2026-11-28T00:01:00.000Z",
  ...overrides,
});

describe("fitCardToByteBudget", () => {
  it("leaves small cards unchanged and schema-valid", () => {
    const card = fitCardToByteBudget(run());
    assert.deepEqual(card, run());
    assert.equal(pipelineCardSchema.safeParse(card).success, true);
  });

  it("caps free-text fields to their schema limits", () => {
    const card = fitCardToByteBudget(run({ summary: "s".repeat(50_000), task: "t".repeat(50_000), message: "m".repeat(5000) }));
    assert.ok(card.summary.length <= MAX_SUMMARY_CHARS);
    assert.ok(card.task.length <= MAX_TASK_CHARS);
    assert.match(card.summary, /\[truncated\]$/);
    assert.equal(pipelineCardSchema.safeParse(card).success, true);
    assert.ok(cardByteLength(card) <= CARD_MAX_BYTES);
  });

  it("stays within 32 KiB with multi-byte text", () => {
    // 4-byte emoji and 3-byte CJK fill every field well past the budget in bytes.
    const card = fitCardToByteBudget(run({ summary: "😀".repeat(3000), task: "漢".repeat(4000), message: "😀".repeat(500) }));
    assert.ok(cardByteLength(card) <= CARD_MAX_BYTES, String(cardByteLength(card)));
    assert.equal(pipelineCardSchema.safeParse(card).success, true);
    // No lone surrogates left behind by a cut.
    assert.doesNotMatch(card.summary ?? "", /[\ud800-\udbff](?![\udc00-\udfff])/);
  });

  it("fits a tight budget by dropping fields in order", () => {
    const card = fitCardToByteBudget(run({ summary: "x".repeat(4000), task: "y".repeat(3000) }), 1500);
    assert.ok(cardByteLength(card) <= 1500);
    assert.equal(pipelineCardSchema.safeParse(card).success, true);
  });

  it("bounds 40,000-character profile names, ids, and timestamps (QA repro)", () => {
    const huge = "n".repeat(40_000);
    const emoji = "😀".repeat(20_000);
    const card = fitCardToByteBudget(
      run({
        runId: huge,
        workspaceId: huge,
        triggerAgentId: huge,
        parentRunId: huge,
        attentionAgentId: emoji,
        startedAt: huge,
        updatedAt: huge,
        finishedAt: huge,
        task: emoji,
        summary: emoji,
        message: emoji,
        workers: Array.from({ length: 40 }, (_, index) => ({
          role: "reviewer",
          agentId: `${index}${huge}`,
          profileId: emoji,
          profileName: index % 2 ? huge : emoji,
        })),
      }),
    );
    const bytes = new TextEncoder().encode(JSON.stringify(card)).length;
    assert.ok(bytes <= 32 * 1024, String(bytes));
    pipelineCardSchema.parse(card);
    assert.ok(card.workers.length <= MAX_CARD_WORKERS);
    assert.ok(card.workers.every((worker) => worker.profileName.length <= MAX_PROFILE_NAME_CHARS));
    assert.ok(card.workers[card.workers.length - 1].agentId.startsWith("39"), "the newest workers are kept");
  });

  it("keeps a single oversized profile name card under budget", () => {
    const card = fitCardToByteBudget(
      run({ workers: [{ role: "implementer", agentId: "a1", profileId: "p", profileName: "x".repeat(40_000) }] }),
    );
    assert.ok(cardByteLength(card) <= CARD_MAX_BYTES);
    pipelineCardSchema.parse(card);
  });

  it("drops variable fields before giving up, and throws instead of returning an oversized card", () => {
    const trimmed = fitCardToByteBudget(run({ summary: "s".repeat(5000), task: "t".repeat(5000), message: "m".repeat(900) }), 700);
    assert.ok(cardByteLength(trimmed) <= 700);
    assert.throws(() => fitCardToByteBudget(run(), 100), CardBudgetError);
  });

  it("does not mutate its input", () => {
    const input = run({ summary: "x".repeat(40_000) });
    const copy = structuredClone(input);
    fitCardToByteBudget(input);
    assert.deepEqual(input, copy);
  });
});

describe("helpers", () => {
  it("keepHead marks cuts and handles tiny limits", () => {
    assert.equal(keepHead("abc", 10), "abc");
    assert.match(keepHead("a".repeat(100), 30), /^a+ \.\.\.\[truncated\]$/);
    assert.equal(keepHead("abcdef", 3), "abc");
  });

  it("utf8ByteLength counts bytes", () => {
    assert.equal(utf8ByteLength("a😀"), 5);
  });

  it("compactStatusFor keeps only small fields", () => {
    assert.deepEqual(compactStatusFor(run()), {
      runId: "run1",
      mode: "ship",
      status: "changes_requested",
      stage: "done",
      fixRound: 1,
      verdict: "changes_requested",
      updatedAt: "2026-11-28T00:01:00.000Z",
    });
  });

  it("validates runs and RPC input", () => {
    assert.equal(pipelineRunSchema.safeParse(run()).success, true);
    assert.equal(pipelineRunSchema.safeParse(run({ status: "done" })).success, false);
    assert.equal(startPipelineRpc.input.safeParse({ mode: "qa", workspaceId: "ws" }).success, true);
    assert.equal(startPipelineRpc.input.safeParse({ mode: "gitops", workspaceId: "ws" }).success, false);
    assert.equal(startPipelineRpc.input.safeParse({ mode: "qa", workspaceId: "" }).success, false);
  });
});
