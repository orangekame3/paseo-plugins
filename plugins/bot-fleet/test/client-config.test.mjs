import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buttonPalette } from "../client/theme.ts";
import { HOST_DATA_QUERY_TIMING } from "../shared/settings.ts";

const theme = (overrides = {}) => ({
  colors: {
    surface0: "#101010",
    surface1: "#181818",
    surface2: "#202020",
    border: "#303030",
    foreground: "#f0f0f0",
    foregroundMuted: "#a0a0a0",
    accent: "#3366ff",
    accentForeground: "#ffffff",
    statusSuccess: "#22aa66",
    statusWarning: "#dd8822",
    statusDanger: "#ee4455",
    ...overrides,
  },
});

describe("host data refresh (review #5)", () => {
  it("refetches workspaces and profiles every minute while mounted", () => {
    assert.equal(HOST_DATA_QUERY_TIMING.refetchInterval, 60_000);
    assert.equal(HOST_DATA_QUERY_TIMING.staleTime, 60_000);
  });
});

describe("buttonPalette (review #6)", () => {
  it("draws danger buttons from the theme's danger token, never a fixed color", () => {
    const dark = buttonPalette("danger", theme());
    assert.deepEqual(dark, { background: "#ee44551f", text: "#ee4455", border: "#ee4455", borderWidth: 1 });
    const light = buttonPalette("danger", theme({ statusDanger: "#c01020", surface2: "#eeeeee" }));
    assert.equal(light.text, "#c01020");
    assert.equal(light.border, "#c01020");
  });

  it("falls back to surface2 when the danger token is not a hex color", () => {
    const palette = buttonPalette("danger", theme({ statusDanger: "rgb(200, 0, 0)" }));
    assert.equal(palette.background, "#202020");
    assert.equal(palette.text, "rgb(200, 0, 0)");
  });

  it("uses only theme tokens for every variant", () => {
    const t = theme();
    const tokens = new Set(Object.values(t.colors));
    for (const variant of ["primary", "danger", "secondary"]) {
      const palette = buttonPalette(variant, t);
      assert.ok(tokens.has(palette.text), `${variant} text is a theme token`);
      assert.ok(tokens.has(palette.border), `${variant} border is a theme token`);
    }
    assert.deepEqual(buttonPalette("primary", t), { background: "#3366ff", text: "#ffffff", border: "#3366ff", borderWidth: 0 });
    assert.deepEqual(buttonPalette("secondary", t), { background: "#202020", text: "#f0f0f0", border: "#303030", borderWidth: 1 });
  });
});
