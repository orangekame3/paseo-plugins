import type { PluginTheme } from "@getpaseo/plugin";
import { usePaseo, type PluginIconProps, type PluginPaseoApi } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { Component, useCallback, useEffect, useRef, useState, type ComponentType, type ReactNode } from "react";
import { ActivityIndicator, Pressable, ScrollView, Text, View } from "react-native";
import type { InboxItem, InboxKind, InboxPermission } from "../shared/contracts";
import {
  buildPermissionResponse,
  canRespondInline,
  describePermission,
  errorMessage,
  KIND_ICONS,
  KIND_LABELS,
  KIND_TONES,
  permissionActionLabel,
  type BadgeTone,
  type PermissionDecision,
  type PermissionResponse,
} from "../shared/inbox-model";

// Named aliases keep generic arguments capitalized for the mobile-compatibility audit.
type Text_ = string;
type Flag = boolean;

// ---------------------------------------------------------------------------
// Compile-time proof that our structural response matches the SDK contract.

type SdkAgentHandle = ReturnType<PluginPaseoApi["agents"]["ref"]>;
type SdkPermissionResponse = Parameters<SdkAgentHandle["respondToPermission"]>[0]["response"];
const asSdkResponse = (response: PermissionResponse): SdkPermissionResponse => response;

// ---------------------------------------------------------------------------
// Theme helpers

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

/** A translucent wash of a `#rgb` or `#rrggbb` color. Undefined for other formats. */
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

function buttonPalette(variant: ButtonVariant, theme: PluginTheme) {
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

// ---------------------------------------------------------------------------
// Icons

export function KindIcon({ kind, theme, size = 18 }: { kind: InboxKind; theme: PluginTheme; size?: number }) {
  return <Icon name={KIND_ICONS[kind]} size={size} color={toneColor(KIND_TONES[kind], theme)} />;
}

const sidebarIcons = new Map<Text_, ComponentType<PluginIconProps>>();

/**
 * Stable icon components for `SidebarRow`. `Icon` renders nothing for an unknown name, so a
 * renamed Lucide icon never throws inside the sidebar. Kinds that block an agent keep their hue.
 */
export function sidebarIcon(name: string, color: string | null): ComponentType<PluginIconProps> {
  const key = `${name}|${color ?? ""}`;
  let icon = sidebarIcons.get(key);
  if (!icon) {
    const SidebarIcon = (props: PluginIconProps) => <Icon name={name} size={props.size} color={color ?? props.color} />;
    SidebarIcon.displayName = `AgentInboxIcon(${name})`;
    icon = SidebarIcon;
    sidebarIcons.set(key, icon);
  }
  return icon;
}

export function kindSidebarIcon(kind: InboxKind, theme: PluginTheme): ComponentType<PluginIconProps> {
  const tinted = kind !== "completed";
  return sidebarIcon(KIND_ICONS[kind], tinted ? toneColor(KIND_TONES[kind], theme) : null);
}

// ---------------------------------------------------------------------------
// Small primitives

export function Pill({
  label,
  tone,
  theme,
  strong = false,
}: {
  label: string;
  tone: BadgeTone;
  theme: PluginTheme;
  strong?: boolean;
}) {
  const color = toneColor(tone, theme);
  return (
    <View
      style={{
        paddingHorizontal: 7,
        paddingVertical: 1,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: tint(color, 0.45) ?? color,
        backgroundColor: strong ? color : tint(color, 0.14),
        alignSelf: "flex-start",
      }}
    >
      <Text numberOfLines={1} style={{ fontSize: 11, fontWeight: "600", color: strong ? theme.colors.surface0 : color }}>
        {label}
      </Text>
    </View>
  );
}

export function KindPill({ kind, theme, label }: { kind: InboxKind; theme: PluginTheme; label?: string }) {
  return <Pill label={label ?? KIND_LABELS[kind]} tone={KIND_TONES[kind]} theme={theme} />;
}

export function ActionButton({
  label,
  onPress,
  theme,
  variant = "secondary",
  disabled = false,
  busy = false,
  compact = false,
}: {
  label: string;
  onPress(): void;
  theme: PluginTheme;
  variant?: ButtonVariant;
  disabled?: boolean;
  busy?: boolean;
  compact?: boolean;
}) {
  const palette = buttonPalette(variant, theme);
  const inactive = disabled || busy;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: inactive, busy }}
      disabled={inactive}
      onPress={onPress}
      style={({ pressed }) => ({
        minHeight: compact ? 30 : 34,
        paddingHorizontal: compact ? 10 : 14,
        borderRadius: 8,
        borderWidth: palette.borderWidth,
        borderColor: palette.border,
        backgroundColor: palette.background,
        opacity: inactive ? 0.55 : pressed ? 0.8 : 1,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 6,
      })}
    >
      {busy ? <ActivityIndicator size="small" color={palette.text} /> : null}
      <Text numberOfLines={1} style={{ color: palette.text, fontSize: 13, fontWeight: "600" }}>
        {label}
      </Text>
    </Pressable>
  );
}

// ---------------------------------------------------------------------------
// Permission responses

type PendingMap = Readonly<Record<Text_, PermissionDecision>>;

export interface PermissionResponder {
  pendingDecision(agentId: string, requestId: string): PermissionDecision | null;
  respond(item: Pick<InboxItem, "agentId" | "agentTitle">, request: InboxPermission, decision: PermissionDecision): Promise<Flag>;
}

/** Sends one explicit Approve or Deny per press. Never responds on its own. */
export function usePermissionResponder(): PermissionResponder {
  const paseo = usePaseo();
  const toast = useToast();
  const [pending, setPending] = useState<PendingMap>({});
  const pendingRef = useRef<PendingMap>({});
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const update = useCallback((key: string, decision: PermissionDecision | null) => {
    const next: Record<Text_, PermissionDecision> = { ...pendingRef.current };
    if (decision) next[key] = decision;
    else delete next[key];
    pendingRef.current = next;
    if (mounted.current) setPending(next);
  }, []);

  const respond = useCallback(
    async (item: Pick<InboxItem, "agentId" | "agentTitle">, request: InboxPermission, decision: PermissionDecision) => {
      const key = `${item.agentId}:${request.id}`;
      if (pendingRef.current[key]) return false;
      update(key, decision);
      try {
        await paseo.agents.ref(item.agentId).respondToPermission({
          requestId: request.id,
          response: asSdkResponse(buildPermissionResponse(request, decision)),
        });
        toast.show(decision === "allow" ? `Approved for ${item.agentTitle}` : `Denied for ${item.agentTitle}`, {
          variant: decision === "allow" ? "success" : "default",
        });
        return true;
      } catch (error) {
        toast.error(`Could not ${decision === "allow" ? "approve" : "deny"}: ${errorMessage(error)}`);
        return false;
      } finally {
        update(key, null);
      }
    },
    [paseo, toast, update],
  );

  const pendingDecision = useCallback(
    (agentId: string, requestId: string) => pending[`${agentId}:${requestId}`] ?? null,
    [pending],
  );

  return { pendingDecision, respond };
}

function rawTarget(permission: InboxPermission): string | null {
  const input = permission.input ?? {};
  for (const key of ["command", "file_path", "path", "url", "pattern"]) {
    const value = input[key];
    if (typeof value === "string" && value.trim()) return value;
  }
  return null;
}

export function PermissionBox({
  item,
  permission,
  theme,
  responder,
  compact = false,
}: {
  item: InboxItem;
  permission: InboxPermission;
  theme: PluginTheme;
  responder: PermissionResponder;
  compact?: boolean;
}) {
  const colors = theme.colors;
  const [expanded, setExpanded] = useState(false);
  const pending = responder.pendingDecision(item.agentId, permission.id);
  const inline = canRespondInline(permission);
  const description = describePermission(permission);
  const target = rawTarget(permission);
  const accent = colors.statusWarning;
  const long = target !== null && (target.length > 160 || target.split("\n").length > 3);
  return (
    <View
      style={{
        gap: 8,
        padding: compact ? 10 : 12,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: tint(accent, 0.5) ?? accent,
        backgroundColor: tint(accent, 0.08) ?? colors.surface1,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Pill label={inline ? permission.name || "Tool" : "Question"} tone="warning" theme={theme} />
        <Text numberOfLines={1} style={{ flex: 1, color: colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>
          {description.title}
        </Text>
      </View>
      {permission.description ? (
        <Text numberOfLines={compact ? 4 : 6} style={{ color: colors.foreground, fontSize: compact ? 13 : 14, lineHeight: compact ? 18 : 20 }}>
          {permission.description}
        </Text>
      ) : null}
      {target ? (
        <View style={{ gap: 4 }}>
          <View style={{ borderRadius: 6, backgroundColor: colors.surface2, paddingHorizontal: 8, paddingVertical: 6 }}>
            {expanded ? (
              <ScrollView style={{ maxHeight: compact ? 180 : 280 }} nestedScrollEnabled>
                <Text selectable style={{ color: colors.foreground, fontSize: 12, fontFamily: "monospace" }}>
                  {target}
                </Text>
              </ScrollView>
            ) : (
              <Text numberOfLines={3} selectable style={{ color: colors.foreground, fontSize: 12, fontFamily: "monospace" }}>
                {target}
              </Text>
            )}
          </View>
          {long ? (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded }}
              hitSlop={6}
              onPress={() => setExpanded((value) => !value)}
              style={{ alignSelf: "flex-start", paddingVertical: 2 }}
            >
              <Text style={{ color: colors.accent, fontSize: 12, fontWeight: "600" }}>
                {expanded ? "Hide full details" : "Show full details"}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
      {inline ? (
        <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
          <ActionButton
            label={permissionActionLabel(permission, "allow")}
            variant="primary"
            theme={theme}
            compact={compact}
            busy={pending === "allow"}
            disabled={pending !== null}
            onPress={() => void responder.respond(item, permission, "allow")}
          />
          <ActionButton
            label={permissionActionLabel(permission, "deny")}
            variant="danger"
            theme={theme}
            compact={compact}
            busy={pending === "deny"}
            disabled={pending !== null}
            onPress={() => void responder.respond(item, permission, "deny")}
          />
        </View>
      ) : (
        <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>Answer this question in the agent view.</Text>
      )}
    </View>
  );
}

// ---------------------------------------------------------------------------
// Error isolation: a throwing sidebar item renders blank, so contain failures locally.

interface BoundaryProps {
  fallback?: ReactNode;
  children: ReactNode;
}

export class SafeBoundary extends Component<BoundaryProps, { failed: Flag }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: unknown) {
    console.warn("[agent-inbox] render failed", error);
  }

  render() {
    if (this.state.failed) return this.props.fallback ?? null;
    return this.props.children;
  }
}
