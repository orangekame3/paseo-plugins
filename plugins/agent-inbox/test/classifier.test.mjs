import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildPreview,
  classifyTurnMessage,
  detectQuestion,
  extractFinalAssistantText,
  MAX_BODY_CHARS,
  MAX_PREVIEW_CHARS,
  stripCodeBlocks,
  truncate,
} from "../shared/classifier.ts";

const isQ = (text) => detectQuestion(text).isQuestion;

describe("detectQuestion: Japanese", () => {
  for (const text of [
    "実装が完了しました。このままマージしてよろしいですか？",
    "テストが2件失敗しています。修正を続けますか",
    "どちらの方針で進めるべきでしょうか。",
    "A案とB案があります。どちらか選んでください。",
    "設定ファイルの場所を教えてください。",
    "差分をご確認ください。",
    "この変更で問題ないか確認をお願いします。",
    "次はどうしますか",
    "削除しても大丈夫ですか",
    "全角の疑問符で終わる文？",
  ]) {
    it(`detects: ${text}`, () => assert.equal(isQ(text), true));
  }

  for (const text of [
    "実装が完了しました。テストもすべて通っています。",
    "動作を確認しました。問題ありません。",
    "A案を選んで実装しました。",
    "何かあればお気軽にお知らせください。",
    "ご不明な点があればご連絡ください。",
  ]) {
    it(`ignores: ${text}`, () => assert.equal(isQ(text), false));
  }
});

describe("detectQuestion: English", () => {
  for (const text of [
    "I found two options. Should I go with the first one",
    "Would you like me to add tests as well?",
    "Please confirm the target branch before I push.",
    "Which option do you prefer: A or B",
    "Let me know whether to keep the old API.",
    "Do you want me to open a PR?",
    "I need your input on the naming.",
    "Done with step one. Want me to continue with step two",
  ]) {
    it(`detects: ${text}`, () => assert.equal(isQ(text), true));
  }

  for (const text of [
    "All tests pass. The refactor is complete.",
    "Let me know if you have any questions.",
    "Feel free to reach out if you need anything else!",
    "Updated the handler so that `value?.trim()` never throws.",
  ]) {
    it(`ignores: ${text}`, () => assert.equal(isQ(text), false));
  }
});

describe("detectQuestion: false positives from code and URLs", () => {
  it("ignores question marks inside fenced code blocks", () => {
    const text = ["Implemented the fix.", "```ts", "const ok = value ? a : b;", "const x = maybe?", "```", "Tests pass."].join("\n");
    assert.equal(isQ(text), false);
  });

  it("ignores tilde fences and unclosed fences", () => {
    assert.equal(isQ("Done.\n~~~\nwhat?\n~~~"), false);
    assert.equal(isQ("Done.\n```\nwhat?"), false);
  });

  it("ignores URLs with query strings", () => {
    assert.equal(isQ("See https://example.com/search?q=1 for details."), false);
    assert.equal(isQ("Docs: https://example.com/page?"), false);
    assert.equal(isQ("Read [the guide](https://example.com/?a=b) for more."), false);
  });

  it("ignores inline code ending with ?", () => {
    assert.equal(isQ("Renamed the flag to `isReady?`"), false);
  });

  it("ignores rhetorical headings but keeps request phrases", () => {
    assert.equal(isQ("## Why does this work?\nBecause the cache is warm."), false);
    assert.equal(isQ("Summary\n\n## Should I also update the docs?"), true);
  });

  it("only checks the tail of a long message", () => {
    const early = "Was this the right call?";
    const filler = Array.from({ length: 10 }, (_, index) => `Step ${index} done.`).join("\n");
    assert.equal(isQ(`${early}\n${filler}`), false);
  });

  it("returns the question lines", () => {
    const result = detectQuestion("Finished the migration.\n\n**Should I drop the old table?**");
    assert.equal(result.isQuestion, true);
    assert.equal(result.question, "Should I drop the old table?");
  });

  it("handles empty text", () => {
    assert.deepEqual(detectQuestion("   "), { isQuestion: false, question: null });
  });
});

describe("classifyTurnMessage", () => {
  it("classifies questions with the question as preview", () => {
    const result = classifyTurnMessage("I updated the API.\n\nWould you like me to bump the version?");
    assert.equal(result.kind, "question");
    assert.equal(result.preview, "Would you like me to bump the version?");
    assert.match(result.body, /I updated the API/);
  });

  it("classifies plain reports as completed", () => {
    const result = classifyTurnMessage("## Summary\n- Fixed the bug\n- Added tests");
    assert.equal(result.kind, "completed");
    assert.equal(result.preview, "Summary Fixed the bug Added tests");
    assert.equal(result.question, null);
  });

  it("caps the body", () => {
    const result = classifyTurnMessage("x".repeat(MAX_BODY_CHARS + 50));
    assert.equal(Array.from(result.body).length, MAX_BODY_CHARS);
    assert.ok(result.body.endsWith("…"));
  });
});

describe("previews", () => {
  it("truncates by characters with an ellipsis", () => {
    assert.equal(truncate("abcdef", 4), "abc…");
    assert.equal(truncate("abc", 4), "abc");
    assert.equal(truncate("日本語のテキスト", 4), "日本語…");
  });

  it("collapses whitespace, markdown, and code blocks", () => {
    const text = "# Title\n\n**Bold** text with `code`.\n\n```sh\nnpm test\n```\n> quoted";
    assert.equal(buildPreview(text), "Title Bold text with code. [code] quoted");
  });

  it("limits the preview length", () => {
    const preview = buildPreview("word ".repeat(200));
    assert.ok(Array.from(preview).length <= MAX_PREVIEW_CHARS);
    assert.ok(preview.endsWith("…"));
  });

  it("strips code blocks but keeps prose", () => {
    assert.equal(stripCodeBlocks("a\n```\nb\n```\nc"), "a\nc");
  });
});

describe("extractFinalAssistantText", () => {
  const entry = (type, text, turnId = "t1", messageId) => ({ turnId, item: { type, text, ...(messageId ? { messageId } : {}) } });

  it("takes the assistant text after the last tool call", () => {
    const entries = [
      entry("user_message", "do it"),
      entry("assistant_message", "Looking at the code."),
      { turnId: "t1", item: { type: "tool_call", name: "Bash" } },
      entry("assistant_message", "Done. ", "t1", "m2"),
      entry("assistant_message", "All tests pass.", "t1", "m2"),
    ];
    assert.equal(extractFinalAssistantText(entries, "t1"), "Done. All tests pass.");
  });

  it("separates distinct messages with a blank line", () => {
    const entries = [entry("assistant_message", "First.", "t1", "a"), entry("assistant_message", "Second?", "t1", "b")];
    assert.equal(extractFinalAssistantText(entries, "t1"), "First.\n\nSecond?");
  });

  it("ignores entries from other turns", () => {
    const entries = [entry("assistant_message", "old", "t0"), entry("assistant_message", "new", "t1")];
    assert.equal(extractFinalAssistantText(entries, "t1"), "new");
    assert.equal(extractFinalAssistantText(entries, "t9"), "");
  });

  it("uses every entry when no turn id is known", () => {
    assert.equal(extractFinalAssistantText([entry("assistant_message", "hi", undefined)], null), "hi");
  });

  it("returns empty text when the turn ends with a tool call", () => {
    const entries = [entry("assistant_message", "Running"), { turnId: "t1", item: { type: "tool_call" } }];
    assert.equal(extractFinalAssistantText(entries, "t1"), "");
  });

  it("skips reasoning between assistant chunks", () => {
    const entries = [entry("assistant_message", "Answer"), entry("reasoning", "thinking")];
    assert.equal(extractFinalAssistantText(entries, "t1"), "Answer");
  });
});
