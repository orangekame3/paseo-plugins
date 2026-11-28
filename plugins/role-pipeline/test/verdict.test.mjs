import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { extractAssistantText, parseVerdict, parseWorkerVerdict, verdictFromLine } from "../shared/verdict.ts";

describe("verdictFromLine", () => {
  it("reads plain, bold, code, bullet, heading, and quoted verdict lines", () => {
    assert.equal(verdictFromLine("VERDICT: APPROVE"), "approve");
    assert.equal(verdictFromLine("verdict: approve"), "approve");
    assert.equal(verdictFromLine("**VERDICT: APPROVE**"), "approve");
    assert.equal(verdictFromLine("**VERDICT:** CHANGES_REQUESTED"), "changes_requested");
    assert.equal(verdictFromLine("`VERDICT: CHANGES_REQUESTED`"), "changes_requested");
    assert.equal(verdictFromLine("- VERDICT: CHANGES_REQUESTED"), "changes_requested");
    assert.equal(verdictFromLine("## Verdict: Approved"), "approve");
    assert.equal(verdictFromLine("> * __VERDICT: changes requested__"), "changes_requested");
    assert.equal(verdictFromLine("1. VERDICT: CHANGES-REQUESTED"), "changes_requested");
    assert.equal(verdictFromLine("   VERDICT = APPROVE  "), "approve");
  });

  it("ignores lines that only mention the word or offer both choices", () => {
    assert.equal(verdictFromLine("I would approve this"), null);
    assert.equal(verdictFromLine("The verdict is up to you"), null);
    assert.equal(verdictFromLine("VERDICT: APPROVE or CHANGES_REQUESTED"), null);
    assert.equal(verdictFromLine("VERDICT: APPROVE or VERDICT: CHANGES_REQUESTED"), null);
    assert.equal(verdictFromLine("VERDICT: APPROVE / CHANGES_REQUESTED"), null);
    assert.equal(verdictFromLine("VERDICT: NOT APPROVED"), null);
    assert.equal(verdictFromLine("VERDICT: pending"), null);
    assert.equal(verdictFromLine("VERDICT:"), null);
  });

  it("keeps a changes verdict that mentions approval later in the line", () => {
    assert.equal(verdictFromLine("VERDICT: CHANGES_REQUESTED (cannot approve yet)"), "changes_requested");
  });
});

describe("parseVerdict", () => {
  it("takes the last explicit verdict line", () => {
    const text = "VERDICT: CHANGES_REQUESTED\nfixed later\n**VERDICT: APPROVE**";
    assert.equal(parseVerdict(text).verdict, "approve");
    const reverse = "VERDICT: APPROVE\n- but then\nVERDICT: CHANGES_REQUESTED";
    assert.equal(parseVerdict(reverse).verdict, "changes_requested");
  });

  it("never turns a missing verdict into approve", () => {
    for (const text of ["Looks good to me, approve!", "", null, undefined, "All tests pass. LGTM."]) {
      assert.equal(parseVerdict(text).verdict, "unknown");
    }
  });

  it("strips verdict lines from the summary, trims, and bounds it", () => {
    const parsed = parseVerdict("\n\nFindings:\n- src/a.ts: missing null check\n\n\n\nVERDICT: CHANGES_REQUESTED\n\n");
    assert.equal(parsed.verdict, "changes_requested");
    assert.equal(parsed.summary, "Findings:\n- src/a.ts: missing null check");
    const long = parseVerdict(`${"x".repeat(10_000)}\nVERDICT: APPROVE`, 200);
    assert.ok(long.summary.length <= 200);
    assert.match(long.summary, /\[truncated\]$/);
  });

  it("handles CRLF line endings", () => {
    assert.equal(parseVerdict("ok\r\nVERDICT: APPROVE\r\n").verdict, "approve");
  });
});

describe("extractAssistantText", () => {
  it("joins assistant messages and skips everything else", () => {
    const entries = [
      { item: { type: "user_message", text: "VERDICT: APPROVE" } },
      { item: { type: "assistant_message", text: "Part one" } },
      { item: { type: "tool_call", name: "bash" } },
      { item: { type: "assistant_message", text: "VERDICT: CHANGES_REQUESTED" } },
      { item: { type: "assistant_message", text: "   " } },
      {},
      null,
    ];
    assert.equal(extractAssistantText(entries), "Part one\nVERDICT: CHANGES_REQUESTED");
  });

  it("returns null for empty or invalid pages", () => {
    assert.equal(extractAssistantText([]), null);
    assert.equal(extractAssistantText(undefined), null);
    assert.equal(extractAssistantText([{ item: { type: "assistant_message", text: 42 } }]), null);
  });
});

describe("parseWorkerVerdict", () => {
  it("prefers the timeline and falls back to the turn's last message", () => {
    assert.equal(parseWorkerVerdict("VERDICT: APPROVE", "VERDICT: CHANGES_REQUESTED").verdict, "approve");
    assert.equal(parseWorkerVerdict("notes without verdict", "VERDICT: CHANGES_REQUESTED").verdict, "changes_requested");
    assert.equal(parseWorkerVerdict(null, "VERDICT: APPROVE").verdict, "approve");
    const unknown = parseWorkerVerdict("detailed notes", "short");
    assert.equal(unknown.verdict, "unknown");
    assert.equal(unknown.summary, "detailed notes");
    assert.equal(parseWorkerVerdict(null, null).verdict, "unknown");
  });
});
