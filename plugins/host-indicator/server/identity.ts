import os from "node:os";
import type { HostIdentity } from "../shared/contracts";
import { resolveHostLabel, type HostIndicatorSettingsValues } from "../shared/settings";

export interface HostInfo {
  hostname: string;
  platform: string;
  arch: string;
  username: string;
}

/** The subset of `node:os` read here, so tests can pass a fake. */
export interface OsSource {
  hostname(): string;
  platform(): string;
  arch(): string;
  userInfo(): { username: string };
}

function safe(read: () => string): string {
  try {
    return read() ?? "";
  } catch {
    return "";
  }
}

/** Reads host facts; any call that throws (for example `userInfo` without a passwd entry) yields "". */
export function collectHostInfo(source: OsSource = os): HostInfo {
  return {
    hostname: safe(() => source.hostname()),
    platform: safe(() => source.platform()),
    arch: safe(() => source.arch()),
    username: safe(() => source.userInfo().username),
  };
}

export function buildHostIdentity(info: HostInfo, values: HostIndicatorSettingsValues): HostIdentity {
  return {
    ...info,
    label: resolveHostLabel(values.label, info.hostname),
    icon: values.icon,
    tone: values.tone,
    showHeaderButton: values.showHeaderButton,
    showSidebarBadge: values.showSidebarBadge,
    showComposerPill: values.showComposerPill,
  };
}
