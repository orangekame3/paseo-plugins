import assert from "node:assert/strict";
import { describe, it } from "node:test";

const {
  AUTO_RELOAD_DEBOUNCE_MS,
  DEFAULT_TAB_PREFERENCES,
  INITIAL_DOCUMENT_STATE,
  documentReducer,
  errorMessageOf,
  formatUpdatedTime,
  hasInlineError,
  isViewMode,
  parseTabPreferences,
  serializeTabPreferences,
} = await import("../shared/live-markdown-state.ts");

function apply(state, ...actions) {
  return actions.reduce(documentReducer, state);
}

const ok = (text, at, extra = {}) => ({ type: "loadSucceeded", text, at, generation: 0, remount: false, ...extra });
const succeed = (state, text, at, extra = {}) =>
  documentReducer(state, ok(text, at, { generation: state.changeGeneration, ...extra }));
const loaded = (text, at = 1000) =>
  succeed(documentReducer(INITIAL_DOCUMENT_STATE, { type: "loadStarted" }), text, at, { remount: true });

describe("tab preferences", () => {
  it("defaults to preview with auto-reload on", () => {
    assert.deepEqual(DEFAULT_TAB_PREFERENCES, { viewMode: "preview", autoReload: true });
  });

  it("parses valid state", () => {
    assert.deepEqual(parseTabPreferences({ viewMode: "source", autoReload: false }), {
      viewMode: "source",
      autoReload: false,
    });
  });

  it("fills missing fields from defaults", () => {
    assert.deepEqual(parseTabPreferences({ viewMode: "source" }), { viewMode: "source", autoReload: true });
    assert.deepEqual(parseTabPreferences({ autoReload: false }), { viewMode: "preview", autoReload: false });
    assert.deepEqual(parseTabPreferences({}), DEFAULT_TAB_PREFERENCES);
  });

  it("replaces invalid fields with defaults", () => {
    assert.deepEqual(parseTabPreferences({ viewMode: "split", autoReload: "yes" }), DEFAULT_TAB_PREFERENCES);
    assert.deepEqual(parseTabPreferences({ viewMode: 1, autoReload: 0 }), DEFAULT_TAB_PREFERENCES);
  });

  it("handles null, undefined, primitives, and arrays", () => {
    for (const raw of [null, undefined, "preview", 42, true, [], ["source"]]) {
      assert.deepEqual(parseTabPreferences(raw), DEFAULT_TAB_PREFERENCES);
    }
  });

  it("ignores unknown keys and serializes only known ones", () => {
    const prefs = parseTabPreferences({ viewMode: "source", autoReload: false, extra: 1 });
    assert.deepEqual(serializeTabPreferences(prefs), { viewMode: "source", autoReload: false });
    assert.deepEqual(parseTabPreferences(serializeTabPreferences(prefs)), prefs);
  });

  it("recognizes view modes", () => {
    assert.equal(isViewMode("preview"), true);
    assert.equal(isViewMode("source"), true);
    assert.equal(isViewMode("Preview"), false);
    assert.equal(isViewMode(null), false);
  });
});

describe("document reducer", () => {
  it("starts loading with no text", () => {
    assert.equal(INITIAL_DOCUMENT_STATE.status, "loading");
    assert.equal(INITIAL_DOCUMENT_STATE.text, null);
    assert.equal(INITIAL_DOCUMENT_STATE.renderRevision, 0);
    assert.equal(INITIAL_DOCUMENT_STATE.hasPendingChange, false);
    assert.equal(INITIAL_DOCUMENT_STATE.changeGeneration, 0);
  });

  it("moves from initial load to ready", () => {
    const state = loaded("# Hello", 1234);
    assert.equal(state.status, "ready");
    assert.equal(state.text, "# Hello");
    assert.equal(state.isReloading, false);
    assert.equal(state.renderRevision, 1);
    assert.equal(state.lastUpdatedAt, 1234);
    assert.equal(state.errorMessage, null);
  });

  it("keeps previous text visible while reloading", () => {
    const reloading = apply(loaded("old"), { type: "loadStarted" });
    assert.equal(reloading.status, "ready");
    assert.equal(reloading.text, "old");
    assert.equal(reloading.isReloading, true);
    assert.equal(reloading.renderRevision, 1);
  });

  it("increments renderRevision on every manual load, even with identical text", () => {
    const first = loaded("same");
    const second = apply(first, { type: "loadStarted" }, ok("same", 2000, { remount: true }));
    const third = apply(second, { type: "loadStarted" }, ok("new", 3000, { remount: true }));
    assert.equal(second.renderRevision, 2);
    assert.equal(second.lastUpdatedAt, 2000);
    assert.equal(third.renderRevision, 3);
    assert.equal(third.text, "new");
  });

  it("only advances the change generation for a disk change with auto-reload on", () => {
    const state = loaded("x");
    const next = documentReducer(state, { type: "changeDetected", autoReload: true });
    assert.equal(next.changeGeneration, state.changeGeneration + 1);
    assert.equal(next.hasPendingChange, false);
    assert.equal(next.text, "x");
    assert.equal(next.renderRevision, state.renderRevision);
  });

  it("sets hasPendingChange for a disk change with auto-reload off", () => {
    const state = apply(loaded("x"), { type: "changeDetected", autoReload: false });
    assert.equal(state.hasPendingChange, true);
    assert.equal(state.text, "x");
    assert.equal(state.status, "ready");
    assert.equal(state.changeGeneration, 1);
    const again = documentReducer(state, { type: "changeDetected", autoReload: false });
    assert.equal(again.hasPendingChange, true);
    assert.equal(again.changeGeneration, 2);
  });

  it("keeps hasPendingChange during reload and clears it on success", () => {
    const pending = apply(loaded("x"), { type: "changeDetected", autoReload: false });
    const reloading = documentReducer(pending, { type: "loadStarted" });
    assert.equal(reloading.hasPendingChange, true);
    const done = succeed(reloading, "y", 5, { remount: true });
    assert.equal(done.hasPendingChange, false);
    assert.equal(done.text, "y");
  });

  it("keeps hasPendingChange when a change arrives during a read (race)", () => {
    // Paused, the user starts a read of version A at generation N.
    const base = loaded("A0");
    const startGeneration = base.changeGeneration;
    const reading = documentReducer(base, { type: "loadStarted" });
    // Version B lands on disk before A resolves: generation N+1.
    const changed = documentReducer(reading, { type: "changeDetected", autoReload: false });
    assert.equal(changed.changeGeneration, startGeneration + 1);
    assert.equal(changed.hasPendingChange, true);
    // A resolves with the generation captured at its start: still stale.
    const staleDone = documentReducer(changed, ok("A", 10, { generation: startGeneration, remount: true }));
    assert.equal(staleDone.text, "A");
    assert.equal(staleDone.status, "ready");
    assert.equal(staleDone.isReloading, false);
    assert.equal(staleDone.hasPendingChange, true);
    // A later read started at N+1 covers B and clears the banner.
    const nextGeneration = staleDone.changeGeneration;
    const rereading = documentReducer(staleDone, { type: "loadStarted" });
    const fresh = documentReducer(rereading, ok("B", 20, { generation: nextGeneration, remount: false }));
    assert.equal(fresh.text, "B");
    assert.equal(fresh.hasPendingChange, false);
  });

  it("keeps hasPendingChange across several changes during a read", () => {
    const base = documentReducer(loaded("A0"), { type: "changeDetected", autoReload: false });
    const startGeneration = base.changeGeneration;
    const state = apply(
      base,
      { type: "loadStarted" },
      { type: "changeDetected", autoReload: false },
      { type: "changeDetected", autoReload: false },
      ok("A", 10, { generation: startGeneration }),
    );
    assert.equal(state.hasPendingChange, true);
    assert.equal(state.changeGeneration, startGeneration + 2);
  });

  it("does not set hasPendingChange for a mid-read change with auto-reload on", () => {
    const base = loaded("A0");
    const state = apply(
      base,
      { type: "loadStarted" },
      { type: "changeDetected", autoReload: true },
      ok("A", 10, { generation: base.changeGeneration }),
    );
    assert.equal(state.hasPendingChange, false);
  });

  it("keeps renderRevision on automatic reloads and increments it on manual reloads", () => {
    const base = loaded("v1");
    assert.equal(base.renderRevision, 1);
    const auto = succeed(
      apply(base, { type: "changeDetected", autoReload: true }, { type: "loadStarted" }),
      "v2",
      2000,
      { remount: false },
    );
    assert.equal(auto.text, "v2");
    assert.equal(auto.renderRevision, 1);
    assert.equal(auto.lastUpdatedAt, 2000);
    const manual = succeed(documentReducer(auto, { type: "loadStarted" }), "v2", 3000, { remount: true });
    assert.equal(manual.renderRevision, 2);
    assert.equal(manual.lastUpdatedAt, 3000);
  });

  it("starts with renderRevision 0 when the initial load is automatic", () => {
    const state = succeed(documentReducer(INITIAL_DOCUMENT_STATE, { type: "loadStarted" }), "x", 1, { remount: false });
    assert.equal(state.status, "ready");
    assert.equal(state.renderRevision, 0);
  });

  it("keeps content and shows an inline error when a reload fails", () => {
    const state = apply(loaded("keep me"), { type: "loadStarted" }, { type: "loadFailed", message: "EACCES" });
    assert.equal(state.status, "error");
    assert.equal(state.text, "keep me");
    assert.equal(state.isReloading, false);
    assert.equal(state.errorMessage, "EACCES");
    assert.equal(state.renderRevision, 1);
    assert.equal(hasInlineError(state), true);
  });

  it("shows a full error when the initial load fails", () => {
    const state = apply(INITIAL_DOCUMENT_STATE, { type: "loadStarted" }, { type: "loadFailed", message: "boom" });
    assert.equal(state.status, "error");
    assert.equal(state.text, null);
    assert.equal(state.errorMessage, "boom");
    assert.equal(hasInlineError(state), false);
  });

  it("returns to loading when retrying an initial error", () => {
    const failed = apply(INITIAL_DOCUMENT_STATE, { type: "loadFailed", message: "boom" });
    const retry = documentReducer(failed, { type: "loadStarted" });
    assert.equal(retry.status, "loading");
    assert.equal(retry.isReloading, true);
  });

  it("clears the error after a successful retry", () => {
    const state = apply(loaded("a"), { type: "loadFailed", message: "boom" }, { type: "loadStarted" }, ok("b", 9, { remount: true }));
    assert.equal(state.status, "ready");
    assert.equal(state.errorMessage, null);
    assert.equal(hasInlineError(state), false);
  });

  it("enters the deleted state and clears pending changes and errors", () => {
    const state = apply(
      loaded("doc"),
      { type: "changeDetected", autoReload: false },
      { type: "loadStarted" },
      { type: "fileDeleted" },
    );
    assert.equal(state.status, "deleted");
    assert.equal(state.isReloading, false);
    assert.equal(state.hasPendingChange, false);
    assert.equal(state.errorMessage, null);
  });

  it("stays deleted while checking again", () => {
    const state = apply(loaded("doc"), { type: "fileDeleted" }, { type: "loadStarted" });
    assert.equal(state.status, "deleted");
    assert.equal(state.isReloading, true);
  });

  it("tracks a change while deleted with auto-reload off", () => {
    const state = apply(loaded("doc"), { type: "fileDeleted" }, { type: "changeDetected", autoReload: false });
    assert.equal(state.status, "deleted");
    assert.equal(state.hasPendingChange, true);
  });

  it("recovers from deleted on a later successful load", () => {
    const state = apply(loaded("doc"), { type: "fileDeleted" }, { type: "loadStarted" }, ok("restored", 77, { remount: true }));
    assert.equal(state.status, "ready");
    assert.equal(state.text, "restored");
    assert.equal(state.renderRevision, 2);
    assert.equal(state.lastUpdatedAt, 77);
  });

  it("recovers from deleted on an initial load that was deleted", () => {
    const state = apply(INITIAL_DOCUMENT_STATE, { type: "fileDeleted" }, { type: "loadStarted" }, ok("back", 1, { remount: true }));
    assert.equal(state.status, "ready");
    assert.equal(state.renderRevision, 1);
  });

  it("ignores unknown actions", () => {
    const state = loaded("x");
    assert.equal(documentReducer(state, { type: "nope" }), state);
  });
});

describe("helpers", () => {
  it("formats the updated time as HH:MM:SS in local time", () => {
    const ts = new Date(2026, 10, 30, 9, 5, 7).getTime();
    assert.equal(formatUpdatedTime(ts), "09:05:07");
    const late = new Date(2026, 10, 30, 23, 59, 59).getTime();
    assert.equal(formatUpdatedTime(late), "23:59:59");
    const midnight = new Date(2026, 0, 1, 0, 0, 0).getTime();
    assert.equal(formatUpdatedTime(midnight), "00:00:00");
  });

  it("returns empty text for missing or invalid timestamps", () => {
    assert.equal(formatUpdatedTime(null), "");
    assert.equal(formatUpdatedTime(Number.NaN), "");
    assert.equal(formatUpdatedTime(Number.POSITIVE_INFINITY), "");
    assert.equal(formatUpdatedTime(8.64e15 + 1), "");
  });

  it("derives error messages", () => {
    assert.equal(errorMessageOf(new Error("disk full")), "disk full");
    assert.equal(errorMessageOf("plain"), "plain");
    assert.equal(errorMessageOf(new Error("")), "Could not read the file.");
    assert.equal(errorMessageOf(undefined), "Could not read the file.");
    assert.equal(errorMessageOf({}), "Could not read the file.");
  });

  it("uses a short debounce for automatic reloads", () => {
    assert.equal(AUTO_RELOAD_DEBOUNCE_MS, 120);
  });
});
