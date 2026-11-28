import type { PluginTheme } from "@getpaseo/plugin";
import type { BadgeTone, BotState } from "../shared/fleet-model";

/** Maps a badge tone onto the active Paseo theme's status tokens. */
export function toneColor(tone: BadgeTone, theme: PluginTheme): string {
  const colors = theme.colors;
  switch (tone) {
    case "warning":
      return colors.statusWarning;
    case "danger":
      return colors.statusDanger;
    case "success":
      return colors.statusSuccess;
    case "info":
      return colors.accent;
    default:
      return colors.foregroundMuted;
  }
}

export const STATE_TONES: Readonly<Record<BotState, BadgeTone>> = {
  needs_attention: "warning",
  error: "danger",
  working: "info",
  idle: "muted",
};

export function stateColor(state: BotState, theme: PluginTheme): string {
  return toneColor(STATE_TONES[state], theme);
}

/**
 * A translucent wash of a `#rgb` or `#rrggbb` color for pill and card backgrounds. Undefined for
 * other formats so callers fall back to a border instead of painting an opaque block.
 */
export function tint(color: string, alpha: number): string | undefined {
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(color);
  const hex = short ? `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}` : color;
  const match = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!match) return undefined;
  const value = Math.round(Math.min(1, Math.max(0, alpha)) * 255)
    .toString(16)
    .padStart(2, "0");
  return `#${match[1]}${value}`;
}

export type ButtonVariant = "primary" | "danger" | "secondary";

export interface ButtonPalette {
  readonly background: string;
  readonly text: string;
  readonly border: string;
  readonly borderWidth: number;
}

/**
 * Button colors from theme tokens only. Danger is a tinted outline in the theme's danger hue so it
 * keeps contrast on every light and dark theme.
 */
export function buttonPalette(variant: ButtonVariant, theme: PluginTheme): ButtonPalette {
  const colors = theme.colors;
  if (variant === "primary") {
    return { background: colors.accent, text: colors.accentForeground, border: colors.accent, borderWidth: 0 };
  }
  if (variant === "danger") {
    return {
      background: tint(colors.statusDanger, 0.12) ?? colors.surface2,
      text: colors.statusDanger,
      border: colors.statusDanger,
      borderWidth: 1,
    };
  }
  return { background: colors.surface2, text: colors.foreground, border: colors.border, borderWidth: 1 };
}
