import type { PluginSvgIcon } from "@getpaseo/plugin";

/** Visual state of one bot. Mirrors `BotState` in fleet-model without importing it at runtime. */
export type BotIconState = "needs_attention" | "error" | "working" | "idle";

// Shared frame: head, side "ears", and an antenna. Faces differ per state.
// Stroke and fill use currentColor so the host can tint the icon for any theme.
const OPEN =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">';
const FRAME = '<rect x="4" y="6" width="16" height="13" rx="3"/><path d="M12 6V3"/><path d="M2 11v3"/><path d="M22 11v3"/>';
const CLOSE = "</svg>";

function botSvg(face: string): PluginSvgIcon {
  return { svg: `${OPEN}${FRAME}${face}${CLOSE}` };
}

/** Wide eyes, open mouth, and a lit antenna tip: the bot is waiting on you. */
export const BOT_ICON_NEEDS_ATTENTION = botSvg(
  '<circle cx="12" cy="2" r="1" fill="currentColor"/><circle cx="9" cy="11.5" r="1.5"/><circle cx="15" cy="11.5" r="1.5"/><circle cx="12" cy="16" r="1"/>',
);

/** A focused visor: the bot is busy. */
export const BOT_ICON_WORKING = botSvg('<rect x="7" y="10" width="10" height="3" rx="1.5"/><path d="M10 16.5h4"/>');

/** Crossed-out eyes and a frown: the bot hit an error. */
export const BOT_ICON_ERROR = botSvg(
  '<path d="M8 10l2 2"/><path d="M10 10l-2 2"/><path d="M14 10l2 2"/><path d="M16 10l-2 2"/><path d="M9.5 17q2.5-2 5 0"/>',
);

/** Closed eyes and a flat mouth: the bot is resting. */
export const BOT_ICON_IDLE = botSvg('<path d="M8 12h2"/><path d="M14 12h2"/><path d="M10 16h4"/>');

export const BOT_ICONS: Readonly<Record<BotIconState, PluginSvgIcon>> = {
  needs_attention: BOT_ICON_NEEDS_ATTENTION,
  error: BOT_ICON_ERROR,
  working: BOT_ICON_WORKING,
  idle: BOT_ICON_IDLE,
};

export function botIconFor(state: BotIconState): PluginSvgIcon {
  return BOT_ICONS[state] ?? BOT_ICON_IDLE;
}
