import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { findSvgIconProblem } from "@getpaseo/plugin";
import * as icons from "../shared/bot-icons.ts";

const exportedIcons = Object.entries(icons).filter(
  ([, value]) => value && typeof value === "object" && typeof value.svg === "string",
);

describe("bot icons", () => {
  it("exports one icon per state plus the state map", () => {
    assert.deepEqual(Object.keys(icons.BOT_ICONS).sort(), ["error", "idle", "needs_attention", "working"]);
    assert.ok(exportedIcons.length >= 4);
  });

  for (const [name, icon] of exportedIcons) {
    it(`${name} passes findSvgIconProblem`, () => {
      assert.equal(findSvgIconProblem(icon.svg), null);
    });
  }

  for (const [state, icon] of Object.entries(icons.BOT_ICONS)) {
    it(`${state} is a self-contained 24x24 currentColor SVG`, () => {
      assert.equal(findSvgIconProblem(icon.svg), null);
      assert.match(icon.svg, /^<svg\s/);
      assert.match(icon.svg, /viewBox="0 0 24 24"/);
      assert.match(icon.svg, /stroke="currentColor"/);
      assert.doesNotMatch(icon.svg, /#[0-9a-f]{3,8}\b/i, "no hard-coded colors");
      assert.match(icon.svg, /<\/svg>$/);
    });
  }

  it("uses a distinct face for every state", () => {
    const svgs = new Set(Object.values(icons.BOT_ICONS).map((icon) => icon.svg));
    assert.equal(svgs.size, 4);
  });

  it("falls back to the idle icon for unknown states", () => {
    assert.equal(icons.botIconFor("working"), icons.BOT_ICON_WORKING);
    assert.equal(icons.botIconFor("unknown"), icons.BOT_ICON_IDLE);
  });
});
