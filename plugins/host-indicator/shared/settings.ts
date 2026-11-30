import { defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

// Keep this module free of relative imports: tests load it directly with Node.

/** Lucide icons offered for the host badge. */
export const HOST_ICONS = ["Server", "Laptop", "Monitor", "Cloud", "Cpu", "Terminal", "Container", "HardDrive"] as const;
export type HostIcon = (typeof HOST_ICONS)[number];

/** Workspace row badge tones offered for the host badge. */
export const HOST_TONES = ["info", "success", "warning", "danger", "muted"] as const;
export type HostTone = (typeof HOST_TONES)[number];

export const MAX_LABEL_CHARS = 48;
export const FALLBACK_HOST_LABEL = "host";

/** Host-scoped: each daemon keeps its own label, so every client sees the same name for a host. */
export const hostIndicatorSettings = defineSettings({
  id: "config",
  scope: "host",
  version: 1,
  schema: z.object({
    /** Empty means use the daemon's hostname. */
    label: z.string().max(MAX_LABEL_CHARS).default(""),
    icon: z.enum(HOST_ICONS).default("Server"),
    tone: z.enum(HOST_TONES).default("info"),
    showHeaderButton: z.boolean().default(true),
    showSidebarBadge: z.boolean().default(true),
    showComposerPill: z.boolean().default(true),
  }),
});

export type HostIndicatorSettingsValues = z.output<typeof hostIndicatorSettings.schema>;

/** The configured label, else the hostname, else a generic name. */
export function resolveHostLabel(configuredLabel: string, hostname: string): string {
  return configuredLabel.trim() || hostname.trim() || FALLBACK_HOST_LABEL;
}
