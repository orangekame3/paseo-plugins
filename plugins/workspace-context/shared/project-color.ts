// Deterministic per-project colors. No imports, so tests can load it directly with Node.

export type Appearance = "light" | "dark";

/** One swatch: fill plus the ink used for the initial drawn on it. */
export interface SwatchColors {
  fill: string;
  ink: string;
}

export interface PaletteEntry {
  id: string;
  /** Deeper tone that keeps contrast on light surfaces; white ink. */
  light: SwatchColors;
  /** Brighter tone that stands out on dark surfaces; dark ink. */
  dark: SwatchColors;
}

const WHITE = "#FFFFFF";
const NEAR_BLACK = "#0B0B10";

/** Twelve distinct hues spread around the color wheel. */
export const PROJECT_PALETTE: readonly PaletteEntry[] = [
  { id: "red", light: { fill: "#DC2626", ink: WHITE }, dark: { fill: "#F87171", ink: NEAR_BLACK } },
  { id: "orange", light: { fill: "#C2410C", ink: WHITE }, dark: { fill: "#FB923C", ink: NEAR_BLACK } },
  { id: "amber", light: { fill: "#B45309", ink: WHITE }, dark: { fill: "#FBBF24", ink: NEAR_BLACK } },
  { id: "lime", light: { fill: "#4D7C0F", ink: WHITE }, dark: { fill: "#A3E635", ink: NEAR_BLACK } },
  { id: "green", light: { fill: "#15803D", ink: WHITE }, dark: { fill: "#4ADE80", ink: NEAR_BLACK } },
  { id: "teal", light: { fill: "#0F766E", ink: WHITE }, dark: { fill: "#2DD4BF", ink: NEAR_BLACK } },
  { id: "cyan", light: { fill: "#0E7490", ink: WHITE }, dark: { fill: "#22D3EE", ink: NEAR_BLACK } },
  { id: "blue", light: { fill: "#2563EB", ink: WHITE }, dark: { fill: "#60A5FA", ink: NEAR_BLACK } },
  { id: "indigo", light: { fill: "#4F46E5", ink: WHITE }, dark: { fill: "#818CF8", ink: NEAR_BLACK } },
  { id: "violet", light: { fill: "#7C3AED", ink: WHITE }, dark: { fill: "#A78BFA", ink: NEAR_BLACK } },
  { id: "fuchsia", light: { fill: "#A21CAF", ink: WHITE }, dark: { fill: "#E879F9", ink: NEAR_BLACK } },
  { id: "pink", light: { fill: "#DB2777", ink: WHITE }, dark: { fill: "#F472B6", ink: NEAR_BLACK } },
];

/** FNV-1a, 32-bit. Stable across platforms and sessions. */
export function hashString(value: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** Normalized color key: the first non-blank candidate, trimmed and lowercased. */
export function colorKey(...candidates: readonly (string | null | undefined)[]): string {
  for (const candidate of candidates) {
    const key = candidate?.trim().toLowerCase();
    if (key) return key;
  }
  return "";
}

/** Palette entry for a key. Blank keys all share the first entry. */
export function paletteEntryFor(key: string): PaletteEntry {
  const normalized = key.trim().toLowerCase();
  if (!normalized) return PROJECT_PALETTE[0];
  return PROJECT_PALETTE[hashString(normalized) % PROJECT_PALETTE.length];
}

export function projectSwatch(key: string, appearance: Appearance): SwatchColors {
  return paletteEntryFor(key)[appearance];
}

/** First letter or digit, uppercased, else `#`. */
export function projectInitial(name: string): string {
  const match = name.trim().match(/[\p{L}\p{N}]/u);
  return match ? match[0].toUpperCase() : "#";
}

function parseRgb(color: string): [number, number, number] | null {
  const value = color.trim();
  const hex = value.match(/^#([0-9a-f]{3,8})$/i);
  if (hex) {
    let digits = hex[1];
    if (digits.length === 3 || digits.length === 4) digits = [...digits.slice(0, 3)].map((d) => d + d).join("");
    if (digits.length !== 6 && digits.length !== 8) return null;
    return [0, 2, 4].map((i) => parseInt(digits.slice(i, i + 2), 16)) as [number, number, number];
  }
  const rgb = value.match(/^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i);
  if (rgb) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  return null;
}

/** Light or dark, judged from a theme surface color. Unreadable colors count as dark. */
export function appearanceOf(surface: string): Appearance {
  const rgb = parseRgb(surface);
  if (!rgb) return "dark";
  const [r, g, b] = rgb.map((channel) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return luminance > 0.4 ? "light" : "dark";
}
