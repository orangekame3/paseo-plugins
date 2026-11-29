import type { PluginTheme } from "@getpaseo/plugin";
import { usePaseo, type PluginIconProps, type PluginPaseoApi } from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { Component, useCallback, useEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from "react";
import { ActivityIndicator, Pressable, ScrollView, Text, View } from "react-native";
import { botIconFor } from "../shared/bot-icons";
import {
  BOT_STATE_LABELS,
  buildPermissionResponse,
  canRespondInline,
  errorMessage,
  permissionActionLabel,
  type BadgeTone,
  type BotState,
  type FleetBot,
  type PermissionDecision,
  type PermissionRequestLike,
  type PermissionResponse,
} from "../shared/fleet-model";
import { summarizePermission } from "../shared/permission-summary";
import { buttonPalette, STATE_TONES, stateColor, tint, toneColor, type ButtonVariant } from "./theme";

// Named aliases keep generic arguments capitalized for the mobile-compatibility audit.
type Text_ = string;
type Flag = boolean;

// ---------------------------------------------------------------------------
// Compile-time proof that our structural response matches the SDK contract.

type SdkAgentHandle = ReturnType<PluginPaseoApi["agents"]["ref"]>;
type SdkPermissionResponse = Parameters<SdkAgentHandle["respondToPermission"]>[0]["response"];
const asSdkResponse = (response: PermissionResponse): SdkPermissionResponse => response;

// ---------------------------------------------------------------------------
// Icons

/** State-tinted bot avatar for screens and popovers. */
export function BotAvatar({ state, theme, size = 22 }: { state: BotState; theme: PluginTheme; size?: number }) {
  return <Icon icon={botIconFor(state)} size={size} color={stateColor(state, theme)} />;
}

/**
 * Stable icon components per state and theme color, for `SidebarRow`. Sidebar rows supply size and
 * their own foreground color. States that need the user keep their status hue; calm states follow
 * the row color so they never compete with selection.
 */
const tintedIcons = new Map<Text_, ComponentType<PluginIconProps>>();

export function sidebarIconFor(state: BotState, theme: PluginTheme): ComponentType<PluginIconProps> {
  const tinted = state === "needs_attention" || state === "error";
  const color = tinted ? stateColor(state, theme) : "";
  const key = `${state}|${color}`;
  let icon = tintedIcons.get(key);
  if (!icon) {
    const StateIcon = (props: PluginIconProps) => (
      <Icon icon={botIconFor(state)} size={props.size} color={tinted ? color : props.color} />
    );
    StateIcon.displayName = `BotFleetIcon(${state})`;
    icon = StateIcon;
    tintedIcons.set(key, icon);
  }
  return icon;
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
      <Text
        numberOfLines={1}
        style={{ fontSize: 11, fontWeight: "600", color: strong ? theme.colors.surface0 : color }}
      >
        {label}
      </Text>
    </View>
  );
}

export function StatePill({ state, theme, label }: { state: BotState; theme: PluginTheme; label?: string }) {
  return <Pill label={label ?? BOT_STATE_LABELS[state]} tone={STATE_TONES[state]} theme={theme} />;
}

export type { ButtonVariant } from "./theme";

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
  const text = palette.text;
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
      {busy ? <ActivityIndicator size="small" color={text} /> : null}
      <Text numberOfLines={1} style={{ color: text, fontSize: 13, fontWeight: "600" }}>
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
  respond(bot: Pick<FleetBot, "id" | "title">, request: PermissionRequestLike, decision: PermissionDecision): Promise<Flag>;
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
    async (bot: Pick<FleetBot, "id" | "title">, request: PermissionRequestLike, decision: PermissionDecision) => {
      const key = `${bot.id}:${request.id}`;
      if (pendingRef.current[key]) return false;
      update(key, decision);
      try {
        await paseo.agents.ref(bot.id).respondToPermission({
          requestId: request.id,
          response: asSdkResponse(buildPermissionResponse(request, decision)),
        });
        toast.show(decision === "allow" ? `Approved for ${bot.title}` : `Denied for ${bot.title}`, {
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

export function PermissionBox({
  bot,
  request,
  theme,
  responder,
  compact = false,
}: {
  bot: FleetBot;
  request: PermissionRequestLike;
  theme: PluginTheme;
  responder: PermissionResponder;
  compact?: boolean;
}) {
  const colors = theme.colors;
  const summary = useMemo(() => summarizePermission(request), [request]);
  const [expanded, setExpanded] = useState(false);
  const pending = responder.pendingDecision(bot.id, request.id);
  const inline = canRespondInline(request);
  const warning = colors.statusWarning;
  const rawNoun = summary.kindLabel === "Shell" ? "command" : "details";
  return (
    <View
      style={{
        gap: 8,
        padding: compact ? 10 : 12,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: tint(warning, 0.5) ?? warning,
        backgroundColor: tint(warning, 0.08) ?? colors.surface1,
      }}
    >
      <View style={{ gap: 6 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Pill label={summary.kindLabel} tone="warning" theme={theme} />
          <Text numberOfLines={1} style={{ flex: 1, color: colors.foregroundMuted, fontSize: 12, fontWeight: "600" }}>
            {summary.title}
          </Text>
        </View>
        {summary.cues.length > 0 ? (
          <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {summary.cues.map((cue) => (
              <Pill key={cue.key} label={cue.label} tone={cue.tone} theme={theme} />
            ))}
          </View>
        ) : null}
      </View>

      {summary.intent ? (
        <Text
          numberOfLines={compact ? 3 : 4}
          style={{ color: colors.foreground, fontSize: compact ? 13 : 14, fontWeight: "600", lineHeight: compact ? 18 : 20 }}
        >
          {summary.intent}
        </Text>
      ) : null}

      {summary.steps.length > 0 ? (
        <View style={{ gap: 2 }}>
          {summary.steps.map((step, index) => {
            const more = /^\+\d+ more steps?$/.test(step);
            return (
              <View key={`${index}:${step}`} style={{ flexDirection: "row", gap: 6 }}>
                <Text style={{ color: colors.foregroundMuted, fontSize: 12 }}>{more ? " " : "\u2022"}</Text>
                <Text
                  numberOfLines={1}
                  style={{
                    flex: 1,
                    color: more ? colors.foregroundMuted : colors.foreground,
                    fontSize: 12,
                    fontStyle: more ? "italic" : "normal",
                  }}
                >
                  {step}
                </Text>
              </View>
            );
          })}
        </View>
      ) : null}

      {summary.cwd ? (
        <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 11 }}>
          In {summary.cwd}
        </Text>
      ) : null}

      {summary.rawTarget ? (
        <View style={{ gap: 4 }}>
          <View style={{ borderRadius: 6, backgroundColor: colors.surface2, paddingHorizontal: 8, paddingVertical: 6 }}>
            {expanded ? (
              <ScrollView style={{ maxHeight: compact ? 180 : 280 }} nestedScrollEnabled>
                <Text selectable style={{ color: colors.foreground, fontSize: 12, fontFamily: "monospace" }}>
                  {summary.rawTarget}
                </Text>
              </ScrollView>
            ) : (
              <Text
                numberOfLines={compact ? 3 : 4}
                selectable
                style={{ color: colors.foreground, fontSize: 12, fontFamily: "monospace" }}
              >
                {summary.targetPreview}
              </Text>
            )}
          </View>
          {summary.isTargetTruncated ? (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ expanded }}
              hitSlop={6}
              onPress={() => setExpanded((value) => !value)}
              style={{ alignSelf: "flex-start", paddingVertical: 2 }}
            >
              <Text style={{ color: colors.accent, fontSize: 12, fontWeight: "600" }}>
                {expanded ? `Hide full ${rawNoun}` : `Show full ${rawNoun}`}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}

      {summary.warning ? (
        <Text numberOfLines={compact ? 2 : 3} style={{ color: colors.foregroundMuted, fontSize: 11 }}>
          Why it asked: {summary.warning}
        </Text>
      ) : null}

      {inline ? (
        <View style={{ flexDirection: "row", gap: 8, flexWrap: "wrap" }}>
          <ActionButton
            label={permissionActionLabel(request, "allow")}
            variant="primary"
            theme={theme}
            compact={compact}
            busy={pending === "allow"}
            disabled={pending !== null}
            onPress={() => void responder.respond(bot, request, "allow")}
          />
          <ActionButton
            label={permissionActionLabel(request, "deny")}
            variant="danger"
            theme={theme}
            compact={compact}
            busy={pending === "deny"}
            disabled={pending !== null}
            onPress={() => void responder.respond(bot, request, "deny")}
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
    console.warn("[bot-fleet] render failed", error);
  }

  render() {
    if (this.state.failed) return this.props.fallback ?? null;
    return this.props.children;
  }
}
