import type { PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { Platform, Pressable, Text, View } from "react-native";
import type { VerificationCard } from "../shared/contracts";
import {
  cardLabelFor,
  followupLabelFor,
  followupToneFor,
  formatDuration,
  outputExpandedByDefault,
  workspaceBadgeFor,
  type BadgeTone,
} from "../shared/presentation";

const MONOSPACE = Platform.select({ ios: "Menlo", android: "monospace", default: "monospace" });

const SOURCE_LABELS: Record<VerificationCard["commandSource"], string> = {
  explicit: "from /verify",
  configured: "from settings",
  detected: "auto-detected",
};

const FOLLOWUP_ICONS: Record<NonNullable<VerificationCard["followup"]>["status"], string> = {
  sent: "Send",
  limit_reached: "CircleStop",
  skipped: "CircleSlash",
  error: "AlertTriangle",
};

function toneColor(tone: BadgeTone, colors: PluginTimelineItemProps<VerificationCard>["theme"]["colors"]): string {
  switch (tone) {
    case "success":
      return colors.statusSuccess;
    case "warning":
      return colors.statusWarning;
    case "danger":
      return colors.statusDanger;
    case "info":
      return colors.accent;
    case "muted":
      return colors.foregroundMuted;
  }
}

export function EvidenceCard({ item, theme, layout }: PluginTimelineItemProps<VerificationCard>) {
  const card = item.data;
  const [expanded, setExpanded] = useState(() => outputExpandedByDefault(card.status));
  const userToggled = useRef(false);

  // The running row is replaced by the final row with the same id; follow the default until the
  // user chooses otherwise.
  useEffect(() => {
    if (!userToggled.current) setExpanded(outputExpandedByDefault(card.status));
  }, [card.status]);

  const statusColor =
    card.status === "passed"
      ? theme.colors.statusSuccess
      : card.status === "running"
        ? theme.colors.accent
        : card.status === "timed_out"
          ? theme.colors.statusWarning
          : theme.colors.statusDanger;

  const followupColor = card.followup ? toneColor(followupToneFor(card.followup.status), theme.colors) : null;

  const styles = useMemo(
    () => ({
      card: {
        borderWidth: 1,
        borderColor: theme.colors.border,
        borderLeftWidth: 3,
        borderLeftColor: statusColor,
        borderRadius: 8,
        backgroundColor: theme.colors.surface1,
        padding: layout.compact ? 10 : 12,
        gap: 8,
        marginVertical: 4,
      },
      header: { flexDirection: "row" as const, alignItems: "center" as const, gap: 8, flexWrap: "wrap" as const },
      badge: {
        flexDirection: "row" as const,
        alignItems: "center" as const,
        gap: 4,
        paddingHorizontal: 8,
        paddingVertical: 2,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: statusColor,
      },
      badgeText: { color: statusColor, fontSize: 12, fontWeight: "600" as const },
      title: { color: theme.colors.foreground, fontSize: 13, fontWeight: "600" as const },
      meta: { color: theme.colors.foregroundMuted, fontSize: 12 },
      command: {
        color: theme.colors.foreground,
        fontFamily: MONOSPACE,
        fontSize: 12,
        backgroundColor: theme.colors.surface2,
        borderRadius: 6,
        paddingHorizontal: 8,
        paddingVertical: 6,
      },
      followup: { flexDirection: "row" as const, alignItems: "center" as const, gap: 6 },
      followupText: { color: followupColor ?? theme.colors.foregroundMuted, fontSize: 12, flexShrink: 1 },
      toggle: { flexDirection: "row" as const, alignItems: "center" as const, gap: 4, alignSelf: "flex-start" as const },
      toggleText: { color: theme.colors.foregroundMuted, fontSize: 12 },
      output: {
        color: theme.colors.foreground,
        fontFamily: MONOSPACE,
        fontSize: 11,
        lineHeight: 16,
        backgroundColor: theme.colors.surface2,
        borderRadius: 6,
        padding: 8,
      },
    }),
    [theme, layout.compact, statusColor, followupColor],
  );

  const label = cardLabelFor(card.status);
  const icon = workspaceBadgeFor(card.status).icon;
  const duration = formatDuration(card.durationMs);
  const meta = [
    SOURCE_LABELS[card.commandSource],
    duration,
    card.exitCode !== null && card.status !== "passed" ? `exit ${card.exitCode}` : null,
  ].filter((part): part is string => Boolean(part));
  const hasOutput = card.outputTail.length > 0;

  return (
    <View style={styles.card} accessibilityLabel={`Verify Gate ${label}: ${card.command}`}>
      <View style={styles.header}>
        <View style={styles.badge}>
          <Icon name={icon} size={12} color={statusColor} />
          <Text style={styles.badgeText}>{label}</Text>
        </View>
        <Text style={styles.title}>Verify Gate</Text>
        {meta.length > 0 ? <Text style={styles.meta}>{meta.join(" · ")}</Text> : null}
      </View>

      <Text style={styles.command} selectable numberOfLines={layout.compact ? 3 : 2}>
        {card.command}
      </Text>

      {card.diffSummary ? <Text style={styles.meta}>{card.diffSummary}</Text> : null}
      {card.status === "running" ? <Text style={styles.meta}>Running in {card.cwd}</Text> : null}

      {card.followup ? (
        <View style={styles.followup} accessibilityLabel={followupLabelFor(card.followup)}>
          <Icon name={FOLLOWUP_ICONS[card.followup.status]} size={12} color={followupColor ?? theme.colors.foregroundMuted} />
          <Text style={styles.followupText} numberOfLines={2}>
            {followupLabelFor(card.followup)}
          </Text>
        </View>
      ) : null}

      {hasOutput ? (
        <View style={{ gap: 6 }}>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded }}
            accessibilityLabel={expanded ? "Hide output" : "Show output"}
            hitSlop={8}
            style={styles.toggle}
            onPress={() => {
              userToggled.current = true;
              setExpanded((value) => !value);
            }}
          >
            <Icon name={expanded ? "ChevronDown" : "ChevronRight"} size={12} color={theme.colors.foregroundMuted} />
            <Text style={styles.toggleText}>
              {expanded ? "Hide output" : "Show output"}
              {card.truncated ? " (tail)" : ""}
            </Text>
          </Pressable>
          {expanded ? (
            <Text style={styles.output} selectable>
              {card.outputTail}
            </Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
