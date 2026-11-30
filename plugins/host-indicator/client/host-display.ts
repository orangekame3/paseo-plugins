import { useRpc, useSettings } from "@getpaseo/plugin/client";
import { useQuery } from "@tanstack/react-query";
import { getHostIdentityRpc, type HostIdentity } from "../shared/contracts";
import {
  HOST_ICONS,
  HOST_TONES,
  hostIndicatorSettings,
  resolveHostLabel,
  type HostIcon,
  type HostIndicatorSettingsValues,
  type HostTone,
} from "../shared/settings";

export const HOST_IDENTITY_QUERY_KEY = ["host-indicator", "identity"] as const;

const DEFAULTS: HostIndicatorSettingsValues = hostIndicatorSettings.schema.parse({});

export function asHostIcon(value: string): HostIcon {
  return (HOST_ICONS as readonly string[]).includes(value) ? (value as HostIcon) : DEFAULTS.icon;
}

export function asHostTone(value: string): HostTone {
  return (HOST_TONES as readonly string[]).includes(value) ? (value as HostTone) : DEFAULTS.tone;
}

export interface HostDisplay {
  label: string;
  icon: HostIcon;
  tone: HostTone;
  showHeaderButton: boolean;
  showSidebarBadge: boolean;
  showComposerPill: boolean;
  identity: HostIdentity | null;
}

/**
 * Daemon facts from one shared query (every sidebar row reuses it) merged with live settings, so a
 * settings change shows at once without refetching. `fallbackLabel` covers the moment before the
 * hostname arrives.
 */
export function useHostDisplay(fallbackLabel: string): HostDisplay {
  const settings = useSettings(hostIndicatorSettings);
  const getIdentity = useRpc(getHostIdentityRpc);
  const query = useQuery({
    queryKey: HOST_IDENTITY_QUERY_KEY,
    queryFn: () => getIdentity({}),
    staleTime: 5 * 60_000,
  });
  const identity = query.data ?? null;
  const values: HostIndicatorSettingsValues =
    settings.status === "ready"
      ? settings.values
      : identity
        ? {
            label: "",
            icon: asHostIcon(identity.icon),
            tone: asHostTone(identity.tone),
            showHeaderButton: identity.showHeaderButton,
            showSidebarBadge: identity.showSidebarBadge,
            showComposerPill: identity.showComposerPill,
          }
        : DEFAULTS;
  const hostname = identity?.hostname ?? "";
  const label =
    settings.status === "ready"
      ? resolveHostLabel(values.label, hostname || fallbackLabel)
      : (identity?.label ?? resolveHostLabel("", fallbackLabel));
  return {
    label,
    icon: values.icon,
    tone: values.tone,
    showHeaderButton: values.showHeaderButton,
    showSidebarBadge: values.showSidebarBadge,
    showComposerPill: values.showComposerPill,
    identity,
  };
}

/** Theme color for a badge tone; info uses the accent. */
export function toneColor(
  tone: HostTone,
  colors: { accent: string; statusSuccess: string; statusWarning: string; statusDanger: string; foregroundMuted: string },
): string {
  switch (tone) {
    case "success":
      return colors.statusSuccess;
    case "warning":
      return colors.statusWarning;
    case "danger":
      return colors.statusDanger;
    case "muted":
      return colors.foregroundMuted;
    default:
      return colors.accent;
  }
}

export function formatPlatform(identity: HostIdentity | null): string {
  if (!identity) return "";
  return [identity.platform, identity.arch].filter(Boolean).join(" / ");
}
