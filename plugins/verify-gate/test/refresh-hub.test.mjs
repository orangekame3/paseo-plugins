import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createRefreshHub } from "../client/refresh-hub.ts";

describe("review fix #6: refresh hub", () => {
  it("calls one listener per client however many rows attach", () => {
    const hub = createRefreshHub();
    const queryClient = {};
    let calls = 0;
    const detach = Array.from({ length: 4 }, () => hub.attach(queryClient, () => (calls += 1)));
    hub.request();
    assert.equal(calls, 1);
    assert.equal(hub.size, 1);

    // Unmounting some rows keeps the listener; unmounting all removes it.
    detach[0]();
    detach[0]();
    detach[1]();
    detach[2]();
    hub.request();
    assert.equal(calls, 2);
    detach[3]();
    hub.request();
    assert.equal(calls, 2);
    assert.equal(hub.size, 0);
  });

  it("keeps clients independent", () => {
    const hub = createRefreshHub();
    const seen = [];
    const a = {};
    const b = {};
    hub.attach(a, () => seen.push("a"));
    hub.attach(a, () => seen.push("a-dup"));
    hub.attach(b, () => seen.push("b"));
    hub.request();
    assert.deepEqual(seen.sort(), ["a", "b"]);
  });
});
