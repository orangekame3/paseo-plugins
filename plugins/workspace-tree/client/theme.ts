import type { PluginTheme } from "@getpaseo/plugin";
import type { Indicator } from "../shared/tree-model";

export function indicatorColor(theme: PluginTheme, indicator: Indicator | null): string {
  switch (indicator) {
    case "needs_input":
    case "attention":
      return theme.colors.statusWarning;
    case "failed":
      return theme.colors.statusDanger;
    case "running":
      return theme.colors.accent;
    case "done":
      return theme.colors.statusSuccess;
    default:
      return theme.colors.foregroundMuted;
  }
}

export const INDICATOR_LABEL: Record<Indicator, string> = {
  needs_input: "Needs input",
  failed: "Failed",
  running: "Running",
  attention: "Needs attention",
  done: "Done",
};

/** Dense sidebar metrics shared by every row. */
export interface RowMetrics {
  readonly minHeight: number;
  readonly paddingHorizontal: number;
  readonly indentStep: number;
  readonly primarySize: number;
  readonly primaryLineHeight: number;
  readonly secondarySize: number;
  readonly secondaryLineHeight: number;
  readonly iconSize: number;
  /** Minimum width and height of icon buttons. */
  readonly touchTarget: number;
  /** Extra press area around small controls. */
  readonly hitSlop: number;
  /** Width of the disclosure chevron slot. */
  readonly disclosureWidth: number;
  readonly rootCardMinHeight: number;
  readonly childCardMinHeight: number;
  readonly rootMarginVertical: number;
  readonly childMarginVertical: number;
  /** Gap between the title line and the meta and role lines. */
  readonly lineGap: number;
  readonly rowPaddingHorizontal: number;
  readonly rootPaddingVertical: number;
  readonly childPaddingVertical: number;
  readonly rootTitleSize: number;
  readonly childTitleSize: number;
  readonly titleLineHeight: number;
  readonly metaSize: number;
  readonly metaLineHeight: number;
  readonly monogramSize: number;
  readonly kickerMonogramSize: number;
}

export function rowMetrics(compact: boolean): RowMetrics {
  return {
    minHeight: compact ? 40 : 28,
    paddingHorizontal: 12,
    indentStep: 14,
    primarySize: 12,
    primaryLineHeight: 16,
    secondarySize: 11,
    secondaryLineHeight: 14,
    iconSize: 14,
    touchTarget: compact ? 40 : 22,
    hitSlop: compact ? 10 : 6,
    disclosureWidth: compact ? 28 : 16,
    rootCardMinHeight: compact ? 52 : 46,
    childCardMinHeight: compact ? 46 : 38,
    rootMarginVertical: 2,
    childMarginVertical: 1.5,
    lineGap: 4,
    rowPaddingHorizontal: 12,
    rootPaddingVertical: 10,
    childPaddingVertical: 7,
    rootTitleSize: 13.5,
    childTitleSize: 13,
    titleLineHeight: 19,
    metaSize: 11.5,
    metaLineHeight: 16,
    monogramSize: 16,
    kickerMonogramSize: 14,
  };
}

/**
 * Project monogram tints. Theme palettes have no categorical colors, so these are fixed mid-tone
 * fills with white text: dark enough for white glyphs, light enough to read on dark surfaces.
 */
export const MONOGRAM_PALETTE: readonly { readonly background: string; readonly foreground: string }[] = [
  { background: "#5B5BD6", foreground: "#FFFFFF" }, // indigo
  { background: "#8E4EC6", foreground: "#FFFFFF" }, // violet
  { background: "#0F7F7A", foreground: "#FFFFFF" }, // teal
  { background: "#A35A0B", foreground: "#FFFFFF" }, // amber
  { background: "#C2365A", foreground: "#FFFFFF" }, // rose
  { background: "#1E7F4F", foreground: "#FFFFFF" }, // emerald
  { background: "#2B6CB0", foreground: "#FFFFFF" }, // sky
  { background: "#6B6F7B", foreground: "#FFFFFF" }, // slate
];
