import type { PluginTheme } from "@getpaseo/plugin";
import type { StepState, Tone } from "../shared/presentation";

/** Maps a tone onto the active Paseo theme's status tokens. */
export function toneColor(tone: Tone, theme: PluginTheme): string {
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

export function stepColor(state: StepState, theme: PluginTheme): string {
  switch (state) {
    case "done":
      return theme.colors.statusSuccess;
    case "active":
      return theme.colors.accent;
    case "blocked":
      return theme.colors.statusDanger;
    default:
      return theme.colors.foregroundMuted;
  }
}
