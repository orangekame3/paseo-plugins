import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  CARD_MAX_BYTES,
  cardByteLength,
  fitCardToByteBudget,
  keepHead,
  keepTail,
  MAX_COMMAND_CHARS,
  runVerifyRpc,
  verificationCardSchema,
} from "../shared/contracts.ts";

const card = (overrides = {}) => ({
  status: "failed",
  command: "npm test",
  commandSource: "explicit",
  cwd: "/repo",
  startedAt: "2026-11-28T00:00:00.000Z",
  finishedAt: "2026-11-28T00:00:01.000Z",
  durationMs: 1000,
  exitCode: 1,
  diffSummary: "1 file changed",
  outputTail: "boom",
  truncated: false,
  ...overrides,
});

const bytes = (value) => Buffer.byteLength(JSON.stringify(value), "utf8");

describe("review fix #5: card byte budget", () => {
  it("fits a 70,000-character command with huge output under 32 KiB and passes the schema", () => {
    const fitted = fitCardToByteBudget(
      card({ command: "x".repeat(70_000), cwd: "/r/".repeat(5000), outputTail: "y".repeat(200_000), diffSummary: "d".repeat(5000) }),
    );
    assert.ok(bytes(fitted) <= 32768, `${bytes(fitted)} bytes`);
    assert.equal(cardByteLength(fitted), bytes(fitted));
    assert.equal(verificationCardSchema.safeParse(fitted).success, true);
    assert.equal(fitted.truncated, true);
    assert.ok(fitted.command.length <= MAX_COMMAND_CHARS);
    assert.ok(fitted.command.endsWith("...[truncated]"));
    assert.ok(fitted.outputTail.endsWith("y"));
  });

  it("fits multi-byte and escape-heavy content", () => {
    const fitted = fitCardToByteBudget(
      card({ command: "😀\"\\".repeat(5000), cwd: "/日本語".repeat(500), outputTail: "😀\"\\\u0001".repeat(10_000) }),
    );
    assert.ok(bytes(fitted) <= CARD_MAX_BYTES, `${bytes(fitted)} bytes`);
    assert.equal(verificationCardSchema.safeParse(fitted).success, true);
    // No broken surrogate pairs at the cut points.
    assert.doesNotMatch(JSON.stringify(fitted), /\\ud[89a-f][0-9a-f]{2}/i);
  });

  it("honors smaller budgets", () => {
    const fitted = fitCardToByteBudget(card({ command: "c".repeat(1500), outputTail: "o".repeat(4000) }), 2048);
    assert.ok(bytes(fitted) <= 2048, `${bytes(fitted)} bytes`);
  });

  it("leaves small cards untouched", () => {
    const original = card();
    assert.deepEqual(fitCardToByteBudget(original), original);
  });

  it("caps commands at the RPC boundary", () => {
    assert.equal(runVerifyRpc.input.safeParse({ workspaceId: "w", command: "x".repeat(MAX_COMMAND_CHARS) }).success, true);
    assert.equal(runVerifyRpc.input.safeParse({ workspaceId: "w", command: "x".repeat(70_000) }).success, false);
  });

  it("keepHead and keepTail stay within their limits", () => {
    assert.equal(keepHead("abc", 10), "abc");
    assert.ok(keepHead("a".repeat(100), 20).length <= 20);
    assert.equal(keepTail("abc", 10, "..."), "abc");
    assert.equal(keepTail("abcdefghij", 6, "..."), "...hij");
    assert.equal(keepTail("abcdefghij", 2, "..."), "");
  });
});
