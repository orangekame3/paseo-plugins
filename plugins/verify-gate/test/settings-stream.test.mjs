import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { streamDisplaySettings } from "../server/settings-stream.ts";

const ready = (showComposerPill, showWorkspaceBadges = true) => ({
  status: "ready",
  revision: "r",
  values: { showComposerPill, showWorkspaceBadges, autoRunOnTurnEnd: true },
});
const fallback = { showComposerPill: true, showWorkspaceBadges: true };
const tick = () => new Promise((r) => setImmediate(r));

function fakeSource(initial) {
  const listeners = new Set();
  let released = 0;
  return {
    source: {
      read: async () => initial,
      subscribe: (listener) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
          released += 1;
        };
      },
    },
    emit: (state) => listeners.forEach((listener) => listener(state)),
    get released() {
      return released;
    },
    get listenerCount() {
      return listeners.size;
    },
  };
}

describe("review fix #7: display settings stream", () => {
  it("pushes the current value, then changes from any client, and releases on abort", async () => {
    const fake = fakeSource(ready(true));
    const events = [];
    const controller = new AbortController();
    streamDisplaySettings(fake.source, fallback, async (event) => void events.push(event), controller.signal, () => {});
    await tick();
    assert.deepEqual(events, [{ showComposerPill: true, showWorkspaceBadges: true }]);

    fake.emit(ready(false));
    fake.emit(ready(false)); // duplicate is dropped
    fake.emit(ready(false, false));
    assert.deepEqual(events.slice(1), [
      { showComposerPill: false, showWorkspaceBadges: true },
      { showComposerPill: false, showWorkspaceBadges: false },
    ]);

    controller.abort();
    await tick();
    assert.equal(fake.released, 1);
    assert.equal(fake.listenerCount, 0);
    fake.emit(ready(true));
    assert.equal(events.length, 3);
  });

  it("pushes the fallback for invalid or unreadable settings", async () => {
    const invalid = fakeSource({ status: "invalid", revision: "r", error: "bad" });
    const events = [];
    streamDisplaySettings(invalid.source, fallback, async (e) => void events.push(e), new AbortController().signal, () => {});
    await tick();
    assert.deepEqual(events, [fallback]);

    const failing = fakeSource(null);
    failing.source.read = async () => {
      throw new Error("offline");
    };
    const more = [];
    streamDisplaySettings(failing.source, fallback, async (e) => void more.push(e), new AbortController().signal, () => {});
    await tick();
    assert.deepEqual(more, [fallback]);
  });

  it("does not let a stale read override a change that arrived first", async () => {
    const fake = fakeSource(ready(true));
    let releaseRead;
    fake.source.read = () => new Promise((resolve) => (releaseRead = () => resolve(ready(true))));
    const events = [];
    streamDisplaySettings(fake.source, fallback, async (e) => void events.push(e), new AbortController().signal, () => {});
    fake.emit(ready(false));
    releaseRead();
    await tick();
    assert.deepEqual(events, [{ showComposerPill: false, showWorkspaceBadges: true }]);
  });
});
