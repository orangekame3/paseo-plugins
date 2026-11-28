import type { PluginTimelineItemProps } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import type { PipelineCard as PipelineCardData } from "../shared/contracts";
import { elapsedMs, formatDuration, isActiveStatus, MODE_LABELS, roundLabel, STATUS_TONES } from "../shared/presentation";
import { FindingsBox, StatusBadge, StepStrip, WorkerChips } from "./components";
import { toneColor } from "./theme";
import { useNow } from "./use-pipelines";

/** Live progress and final verdict of a run, drawn in the timeline of the agent that started it. */
export function PipelineCard({ item, theme, layout }: PluginTimelineItemProps<PipelineCardData>) {
  const run = item.data;
  const [expanded, setExpanded] = useState(false);
  const now = useNow(isActiveStatus(run.status));
  const accent = toneColor(STATUS_TONES[run.status], theme);
  const meta = [MODE_LABELS[run.mode], roundLabel(run), formatDuration(elapsedMs(run, now))].filter(
    (part): part is string => Boolean(part),
  );

  return (
    <View
      accessibilityLabel={`Role Pipeline ${MODE_LABELS[run.mode]}: ${run.status}`}
      style={{
        borderWidth: 1,
        borderColor: theme.colors.border,
        borderLeftWidth: 3,
        borderLeftColor: accent,
        borderRadius: 8,
        backgroundColor: theme.colors.surface1,
        padding: layout.compact ? 10 : 12,
        gap: 8,
        marginVertical: 4,
      }}
    >
      <View style={{ flexDirection: "row", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
        <Icon name="Workflow" size={14} color={theme.colors.accent} />
        <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "600" }}>Role Pipeline</Text>
        <StatusBadge run={run} theme={theme} />
        {meta.length > 0 ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{meta.join(" · ")}</Text> : null}
      </View>
      <StepStrip run={run} theme={theme} compact={layout.compact} />
      {run.task ? (
        <Text style={{ color: theme.colors.foreground, fontSize: 12 }} numberOfLines={layout.compact ? 3 : 2}>
          {run.task}
        </Text>
      ) : null}
      {run.message ? <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>{run.message}</Text> : null}
      <WorkerChips workers={run.workers} theme={theme} />
      {run.summary ? (
        <View style={{ gap: 6 }}>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded }}
            accessibilityLabel={expanded ? "Hide findings" : "Show findings"}
            hitSlop={8}
            onPress={() => setExpanded((value) => !value)}
            style={{ flexDirection: "row", alignItems: "center", gap: 4, alignSelf: "flex-start" }}
          >
            <Icon name={expanded ? "ChevronDown" : "ChevronRight"} size={12} color={theme.colors.foregroundMuted} />
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
              {expanded ? "Hide findings" : run.mode === "gitops" ? "Show Git Ops reply" : "Show findings"}
            </Text>
          </Pressable>
          {expanded ? <FindingsBox text={run.summary} theme={theme} /> : null}
        </View>
      ) : null}
    </View>
  );
}
