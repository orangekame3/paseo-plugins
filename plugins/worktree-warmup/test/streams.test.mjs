import assert from "node:assert/strict";
import { describe, it } from "node:test";
import "./ts-resolve.mjs";

const { streamDisplaySettings } = await import("../server/settings-stream.ts");
const { createCoalescingWriter } = await import("../server/metadata-queue.ts");

const tick = () => new Promise((r) => setImmediate(r));
const ready = (showWorkspaceBadges) => ({ status: "ready", revision: "r", values: { showWorkspaceBadges, enabled: true } });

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
  };
}

describe("display settings stream", () => {
  it("pushes the current value, then distinct changes, and releases on abort", async () => {
    const fake = fakeSource(ready(true));
    const events = [];
    const controller = new AbortController();
    streamDisplaySettings(fake.source, { showWorkspaceBadges: true }, async (event) => void events.push(event), controller.signal, () => {});
    await tick();
    fake.emit(ready(true));
    fake.emit(ready(false));
    fake.emit({ status: "invalid", revision: "x", error: "bad" });
    assert.deepEqual(events, [{ showWorkspaceBadges: true }, { showWorkspaceBadges: false }, { showWorkspaceBadges: true }]);
    controller.abort();
    await tick();
    assert.equal(fake.released, 1);
    fake.emit(ready(false));
    assert.equal(events.length, 3);
  });
});

describe("coalescing metadata writer", () => {
  it("writes in order and skips values replaced while waiting", async () => {
    const writes = [];
    let release;
    const gate = new Promise((r) => (release = r));
    const writer = createCoalescingWriter(async (key, value) => {
      writes.push([key, value]);
      if (value === 1) await gate;
    });
    writer.enqueue("ws", 1);
    await tick();
    writer.enqueue("ws", 2);
    writer.enqueue("ws", 3);
    writer.enqueue("other", 9);
    release();
    await writer.flush();
    assert.deepEqual(writes, [
      ["ws", 1],
      ["other", 9],
      ["ws", 3],
    ]);
  });

  it("logs failures and keeps going", async () => {
    const logged = [];
    const writes = [];
    const writer = createCoalescingWriter(
      async (_key, value) => {
        if (value === "bad") throw new Error("boom");
        writes.push(value);
      },
      (message) => logged.push(message),
    );
    writer.enqueue("ws", "bad");
    await writer.flush();
    writer.enqueue("ws", "good");
    await writer.flush();
    assert.deepEqual(writes, ["good"]);
    assert.equal(logged.length, 1);
  });
});
