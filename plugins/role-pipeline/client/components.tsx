import type { PluginTheme } from "@getpaseo/plugin";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Pressable, Text, View } from "react-native";
import type { PipelineRun, PipelineWorker } from "../shared/contracts";
import { pipelineSteps, ROLE_SHORT_LABELS, STATUS_ICONS, STATUS_LABELS, STATUS_TONES } from "../shared/presentation";
import { stepColor, toneColor } from "./theme";

interface ThemedProps {
  theme: PluginTheme;
  compact: boolean;
}

export function StatusBadge({ run, theme }: { run: PipelineRun; theme: PluginTheme }) {
  const color = toneColor(STATUS_TONES[run.status], theme);
  return (
    <View
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        paddingHorizontal: 8,
        paddingVertical: 2,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: color,
      }}
    >
      <Icon name={STATUS_ICONS[run.status]} size={12} color={color} />
      <Text style={{ color, fontSize: 12, fontWeight: "600" }}>{STATUS_LABELS[run.status]}</Text>
    </View>
  );
}

/** Implement -> QA -> Fix -> Ready for Git Ops. Wraps on narrow screens. */
export function StepStrip({ run, theme, compact }: { run: PipelineRun } & ThemedProps) {
  const steps = pipelineSteps(run);
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: compact ? 4 : 6 }}>
      {steps.map((step, index) => {
        const color = stepColor(step.state, theme);
        const icon =
          step.state === "done"
            ? "CircleCheck"
            : step.state === "active"
              ? "LoaderCircle"
              : step.state === "blocked"
                ? "CircleX"
                : step.state === "skipped"
                  ? "CircleMinus"
                  : "Circle";
        return (
          <View key={step.key} style={{ flexDirection: "row", alignItems: "center", gap: compact ? 4 : 6 }}>
            {index > 0 ? <Icon name="ChevronRight" size={12} color={theme.colors.foregroundMuted} /> : null}
            <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }} accessibilityLabel={`${step.label}: ${step.state}`}>
              <Icon name={icon} size={12} color={color} />
              <Text
                style={{
                  color: step.state === "skipped" ? theme.colors.foregroundMuted : theme.colors.foreground,
                  fontSize: 12,
                  fontWeight: step.state === "active" ? "700" : "500",
                  textDecorationLine: step.state === "skipped" ? "line-through" : "none",
                }}
              >
                {step.label}
              </Text>
            </View>
          </View>
        );
      })}
    </View>
  );
}

/** One chip per worker. Pressable when `onOpen` is given and the client supports navigation. */
export function WorkerChips({
  workers,
  theme,
  onOpen,
}: {
  workers: readonly PipelineWorker[];
  theme: PluginTheme;
  onOpen?: (agentId: string) => void;
}) {
  if (workers.length === 0) return null;
  return (
    <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
      {workers.map((worker) => {
        const content = (
          <>
            <Icon name={worker.role === "reviewer" ? "ShieldCheck" : worker.role === "gitOps" ? "GitBranch" : "Hammer"} size={12} color={theme.colors.foregroundMuted} />
            <Text style={{ color: theme.colors.foreground, fontSize: 12 }} numberOfLines={1}>
              {ROLE_SHORT_LABELS[worker.role]}
            </Text>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 11 }} numberOfLines={1}>
              {worker.profileName}
            </Text>
            {onOpen ? <Icon name="ArrowUpRight" size={12} color={theme.colors.accent} /> : null}
          </>
        );
        const style = {
          flexDirection: "row" as const,
          alignItems: "center" as const,
          gap: 4,
          paddingHorizontal: 8,
          paddingVertical: 4,
          borderRadius: 6,
          borderWidth: 1,
          borderColor: theme.colors.border,
          backgroundColor: theme.colors.surface2,
          maxWidth: "100%" as const,
        };
        return onOpen ? (
          <Pressable
            key={`${worker.role}-${worker.agentId}`}
            accessibilityRole="button"
            accessibilityLabel={`Open ${ROLE_SHORT_LABELS[worker.role]} worker`}
            onPress={() => onOpen(worker.agentId)}
            style={style}
          >
            {content}
          </Pressable>
        ) : (
          <View key={`${worker.role}-${worker.agentId}`} style={style}>
            {content}
          </View>
        );
      })}
    </View>
  );
}

export function ActionButton({
  label,
  icon,
  onPress,
  theme,
  tone = "primary",
  disabled,
}: {
  label: string;
  icon?: string;
  onPress: () => void;
  theme: PluginTheme;
  tone?: "primary" | "secondary" | "danger";
  disabled?: boolean;
}) {
  const background = tone === "primary" ? theme.colors.accent : "transparent";
  const border = tone === "danger" ? theme.colors.statusDanger : tone === "primary" ? theme.colors.accent : theme.colors.border;
  const color =
    tone === "primary" ? theme.colors.accentForeground : tone === "danger" ? theme.colors.statusDanger : theme.colors.foreground;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 6,
        paddingHorizontal: 12,
        paddingVertical: 8,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: border,
        backgroundColor: background,
        opacity: disabled ? 0.5 : 1,
        alignSelf: "flex-start",
      }}
    >
      {icon ? <Icon name={icon} size={14} color={color} /> : null}
      <Text style={{ color, fontSize: 13, fontWeight: "600" }}>{label}</Text>
    </Pressable>
  );
}

/** Findings or summary text, collapsed to a few lines until expanded. */
export function FindingsBox({ text, theme, collapsedLines }: { text: string; theme: PluginTheme; collapsedLines?: number }) {
  return (
    <Text
      selectable
      numberOfLines={collapsedLines}
      style={{
        color: theme.colors.foreground,
        fontSize: 12,
        lineHeight: 17,
        backgroundColor: theme.colors.surface2,
        borderRadius: 6,
        padding: 8,
      }}
    >
      {text}
    </Text>
  );
}
