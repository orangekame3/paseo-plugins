import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  appearanceOf,
  colorKey,
  hashString,
  paletteEntryFor,
  PROJECT_PALETTE,
  projectInitial,
  projectSwatch,
} from "../shared/project-color.ts";

const HEX = /^#[0-9A-F]{6}$/;

function channel(hex, i) {
  const c = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}
const luminance = (hex) => 0.2126 * channel(hex, 0) + 0.7152 * channel(hex, 1) + 0.0722 * channel(hex, 2);
function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

describe("project colors", () => {
  it("is deterministic and case and whitespace insensitive", () => {
    assert.equal(hashString("paseo-plugins"), hashString("paseo-plugins"));
    assert.equal(paletteEntryFor("paseo-plugins"), paletteEntryFor("  Paseo-Plugins "));
    assert.deepEqual(projectSwatch("dotfiles", "dark"), projectSwatch("dotfiles", "dark"));
  });

  it("has 10 to 12 distinct hues with valid colors", () => {
    assert.ok(PROJECT_PALETTE.length >= 10 && PROJECT_PALETTE.length <= 12);
    assert.equal(new Set(PROJECT_PALETTE.map((entry) => entry.id)).size, PROJECT_PALETTE.length);
    assert.equal(new Set(PROJECT_PALETTE.map((entry) => entry.light.fill)).size, PROJECT_PALETTE.length);
    assert.equal(new Set(PROJECT_PALETTE.map((entry) => entry.dark.fill)).size, PROJECT_PALETTE.length);
    for (const entry of PROJECT_PALETTE) {
      for (const swatch of [entry.light, entry.dark]) {
        assert.match(swatch.fill, HEX);
        assert.match(swatch.ink, HEX);
      }
    }
  });

  it("keeps the initial readable on every swatch", () => {
    for (const entry of PROJECT_PALETTE) {
      for (const swatch of [entry.light, entry.dark]) {
        assert.ok(contrast(swatch.fill, swatch.ink) >= 3, `${entry.id} ${swatch.fill}`);
      }
    }
  });

  it("stands out from typical light and dark surfaces", () => {
    for (const entry of PROJECT_PALETTE) {
      assert.ok(contrast(entry.light.fill, "#FFFFFF") >= 3, `light ${entry.id}`);
      assert.ok(contrast(entry.dark.fill, "#18181B") >= 3, `dark ${entry.id}`);
    }
  });

  it("spreads many project names over the whole palette", () => {
    const used = new Set();
    for (let i = 0; i < 400; i += 1) used.add(paletteEntryFor(`project-${i}`).id);
    assert.equal(used.size, PROJECT_PALETTE.length);
  });

  it("falls back for empty and whitespace keys", () => {
    assert.equal(paletteEntryFor(""), PROJECT_PALETTE[0]);
    assert.equal(paletteEntryFor("   "), PROJECT_PALETTE[0]);
    assert.equal(colorKey("", "  ", "Workspace"), "workspace");
    assert.equal(colorKey(null, undefined, " "), "");
  });

  it("derives initials", () => {
    assert.equal(projectInitial("paseo-plugins"), "P");
    assert.equal(projectInitial("  _dotfiles"), "D");
    assert.equal(projectInitial("日本語"), "日");
    assert.equal(projectInitial("---"), "#");
  });

  it("detects light and dark surfaces", () => {
    assert.equal(appearanceOf("#ffffff"), "light");
    assert.equal(appearanceOf("#FAFAFA"), "light");
    assert.equal(appearanceOf("#fff"), "light");
    assert.equal(appearanceOf("#18181b"), "dark");
    assert.equal(appearanceOf("rgb(250, 250, 250)"), "light");
    assert.equal(appearanceOf("rgba(10, 10, 12, 1)"), "dark");
    assert.equal(appearanceOf("not-a-color"), "dark");
  });
});
