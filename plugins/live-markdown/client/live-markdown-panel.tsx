import { useCallback, useEffect, useReducer, useRef, useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import type { PluginTheme } from "@getpaseo/plugin";
import { PluginFileDeletedError, type PluginFilePanelProps } from "@getpaseo/plugin/client";
import { Icon, Loading, Markdown, ScrollView } from "@getpaseo/plugin/client/ui";
import {
  AUTO_RELOAD_DEBOUNCE_MS,
  INITIAL_DOCUMENT_STATE,
  documentReducer,
  errorMessageOf,
  formatUpdatedTime,
  hasInlineError,
  parseTabPreferences,
  serializeTabPreferences,
  type TabPreferences,
  type ViewMode,
} from "../shared/live-markdown-state";

type Colors = PluginTheme["colors"];
type TimeoutFn = typeof setTimeout;
type TimerHandle = ReturnType<TimeoutFn>;

function isDeletedError(error: unknown): boolean {
  return (
    error instanceof PluginFileDeletedError ||
    (error instanceof Error && error.name === "PluginFileDeletedError")
  );
}

function monospaceFamily(platform: PluginFilePanelProps["layout"]["platform"]): string {
  switch (platform) {
    case "ios":
      return "Menlo";
    case "android":
      return "monospace";
    default:
      return "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
  }
}

export function LiveMarkdownPanel({ file, tab, theme, layout }: PluginFilePanelProps) {
  const colors = theme.colors;
  const compact = layout.compact;

  const [prefs, setPrefs] = useState<TabPreferences>(() => parseTabPreferences(tab.state));
  const [state, dispatch] = useReducer(documentReducer, INITIAL_DOCUMENT_STATE);

  // Refs read from the long-lived watcher and async completions.
  const autoReloadRef = useRef(prefs.autoReload);
  const requestIdRef = useRef(0);
  const mountedRef = useRef(true);
  const debounceRef = useRef<TimerHandle | null>(null);
  // Mirrors state.changeGeneration synchronously so a read can capture it when it starts.
  const changeGenerationRef = useRef(0);

  useEffect(() => {
    autoReloadRef.current = prefs.autoReload;
  }, [prefs.autoReload]);

  const clearDebounce = useCallback(() => {
    if (debounceRef.current !== null) {
      clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
  }, []);

  const reload = useCallback(async (options: { remount: boolean }) => {
    clearDebounce();
    const requestId = ++requestIdRef.current;
    const generation = changeGenerationRef.current;
    dispatch({ type: "loadStarted" });
    try {
      const text = await file.readText();
      if (!mountedRef.current || requestId !== requestIdRef.current) return;
      dispatch({ type: "loadSucceeded", text, at: Date.now(), generation, remount: options.remount });
    } catch (error) {
      if (!mountedRef.current || requestId !== requestIdRef.current) return;
      if (isDeletedError(error)) {
        dispatch({ type: "fileDeleted" });
      } else {
        dispatch({ type: "loadFailed", message: errorMessageOf(error) });
      }
    }
  }, [file, clearDebounce]);

  const scheduleReload = useCallback(() => {
    clearDebounce();
    debounceRef.current = setTimeout(() => {
      debounceRef.current = null;
      void reload({ remount: false });
    }, AUTO_RELOAD_DEBOUNCE_MS);
  }, [clearDebounce, reload]);

  useEffect(() => {
    mountedRef.current = true;
    void reload({ remount: false });
    const unsubscribe = file.watch((event) => {
      switch (event.type) {
        case "changed": {
          const autoReload = autoReloadRef.current;
          changeGenerationRef.current += 1;
          dispatch({ type: "changeDetected", autoReload });
          if (autoReload) scheduleReload();
          break;
        }
        case "deleted":
          clearDebounce();
          // Invalidate any in-flight read so it cannot overwrite the deleted state.
          requestIdRef.current += 1;
          dispatch({ type: "fileDeleted" });
          break;
        default:
          break;
      }
    });
    return () => {
      mountedRef.current = false;
      unsubscribe();
      clearDebounce();
      requestIdRef.current += 1;
    };
  }, [file, reload, scheduleReload, clearDebounce]);

  const updatePrefs = useCallback(
    (next: TabPreferences) => {
      setPrefs(next);
      tab.setState(serializeTabPreferences(next));
    },
    [tab],
  );

  const setViewMode = useCallback(
    (viewMode: ViewMode) => {
      if (viewMode !== prefs.viewMode) updatePrefs({ ...prefs, viewMode });
    },
    [prefs, updatePrefs],
  );

  const toggleAutoReload = useCallback(() => {
    const autoReload = !prefs.autoReload;
    autoReloadRef.current = autoReload;
    updatePrefs({ ...prefs, autoReload });
    if (autoReload && state.hasPendingChange) {
      void reload({ remount: false });
    } else if (!autoReload) {
      // A queued automatic reload should not fire after the user paused; surface it as pending.
      if (debounceRef.current !== null) {
        clearDebounce();
        changeGenerationRef.current += 1;
        dispatch({ type: "changeDetected", autoReload: false });
      }
    }
  }, [prefs, updatePrefs, state.hasPendingChange, reload, clearDebounce]);

  // Explicit user action: remount the Markdown renderer for a genuinely fresh render.
  const onReloadPress = useCallback(() => {
    void reload({ remount: true });
  }, [reload]);

  const updatedTime = formatUpdatedTime(state.lastUpdatedAt);
  const statusLabel = state.isReloading ? "Reloading…" : updatedTime ? `Updated ${updatedTime}` : "";

  return (
    <View style={{ flex: 1, backgroundColor: colors.surface0 }}>
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          paddingHorizontal: compact ? 8 : 12,
          paddingVertical: 6,
          borderBottomWidth: 1,
          borderBottomColor: colors.border,
          backgroundColor: colors.surface1,
        }}
      >
        <SegmentedToggle colors={colors} compact={compact} value={prefs.viewMode} onChange={setViewMode} />
        <View style={{ flex: 1, minWidth: 0, alignItems: "flex-end" }}>
          {compact ? (
            state.isReloading ? (
              <View
                accessibilityLabel="Reloading"
                style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: colors.accent }}
              />
            ) : null
          ) : statusLabel ? (
            <Text numberOfLines={1} style={{ color: colors.foregroundMuted, fontSize: 12 }}>
              {statusLabel}
            </Text>
          ) : null}
        </View>
        <ToolbarButton
          colors={colors}
          compact={compact}
          icon={prefs.autoReload ? "Play" : "Pause"}
          label={prefs.autoReload ? "Auto" : "Paused"}
          active={prefs.autoReload}
          accessibilityLabel={prefs.autoReload ? "Auto-reload on. Pause auto-reload" : "Auto-reload paused. Resume auto-reload"}
          accessibilityRole="switch"
          checked={prefs.autoReload}
          onPress={toggleAutoReload}
        />
        <ToolbarButton
          colors={colors}
          compact={compact}
          icon="RefreshCw"
          label="Reload"
          accessibilityLabel="Reload now"
          disabled={state.isReloading && state.text === null}
          onPress={onReloadPress}
        />
      </View>

      {state.hasPendingChange && state.status !== "deleted" ? (
        <Banner
          colors={colors}
          tone={colors.statusWarning}
          icon="FileDiff"
          message="File changed on disk"
          actionLabel="Reload now"
          onAction={onReloadPress}
        />
      ) : null}
      {hasInlineError(state) ? (
        <Banner
          colors={colors}
          tone={colors.statusDanger}
          icon="TriangleAlert"
          message={state.errorMessage ?? "Could not read the file."}
          actionLabel="Retry"
          onAction={onReloadPress}
        />
      ) : null}

      <View style={{ flex: 1 }}>
        {renderBody()}
      </View>
    </View>
  );

  function renderBody(): ReactNode {
    if (state.status === "deleted") {
      return (
        <Notice
          colors={colors}
          icon="FileX"
          iconColor={colors.statusWarning}
          title="File deleted"
          message={`${file.name} no longer exists on disk.${state.hasPendingChange ? " A change was detected since." : ""}`}
          actionLabel="Check again"
          onAction={onReloadPress}
        />
      );
    }
    if (state.text === null) {
      if (state.status === "error") {
        return (
          <Notice
            colors={colors}
            icon="TriangleAlert"
            iconColor={colors.statusDanger}
            title="Could not load file"
            message={state.errorMessage ?? "Could not read the file."}
            actionLabel="Retry"
            onAction={onReloadPress}
          />
        );
      }
      return <Loading />;
    }
    const padding = compact ? 12 : 20;
    if (prefs.viewMode === "source") {
      return (
        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding }}>
          <Text
            selectable
            style={{
              color: colors.foreground,
              fontFamily: monospaceFamily(layout.platform),
              fontSize: 13,
              lineHeight: 20,
            }}
          >
            {state.text}
          </Text>
        </ScrollView>
      );
    }
    return (
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding }}>
        <Markdown key={state.renderRevision}>{state.text}</Markdown>
      </ScrollView>
    );
  }
}

function SegmentedToggle({
  colors,
  compact,
  value,
  onChange,
}: {
  colors: Colors;
  compact: boolean;
  value: ViewMode;
  onChange(value: ViewMode): void;
}) {
  const options: readonly { value: ViewMode; label: string; icon: string }[] = [
    { value: "preview", label: "Preview", icon: "Eye" },
    { value: "source", label: "Source", icon: "Code" },
  ];
  return (
    <View
      accessibilityRole="tablist"
      style={{
        flexDirection: "row",
        borderWidth: 1,
        borderColor: colors.border,
        borderRadius: 6,
        padding: 2,
        backgroundColor: colors.surface0,
      }}
    >
      {options.map((option) => {
        const selected = option.value === value;
        const color = selected ? colors.accentForeground : colors.foregroundMuted;
        return (
          <Pressable
            key={option.value}
            accessibilityRole="tab"
            accessibilityLabel={option.label}
            accessibilityState={{ selected }}
            onPress={() => onChange(option.value)}
            style={({ pressed }) => ({
              flexDirection: "row",
              alignItems: "center",
              gap: 4,
              paddingHorizontal: compact ? 8 : 10,
              minHeight: 26,
              borderRadius: 4,
              backgroundColor: selected ? colors.accent : pressed ? colors.surface2 : "transparent",
            })}
          >
            <Icon name={option.icon} size={14} color={color} />
            {compact ? null : <Text style={{ color, fontSize: 12, fontWeight: "500" }}>{option.label}</Text>}
          </Pressable>
        );
      })}
    </View>
  );
}

function ToolbarButton({
  colors,
  compact,
  icon,
  label,
  accessibilityLabel,
  accessibilityRole = "button",
  active = false,
  checked,
  disabled = false,
  onPress,
}: {
  colors: Colors;
  compact: boolean;
  icon: string;
  label: string;
  accessibilityLabel: string;
  accessibilityRole?: "button" | "switch";
  active?: boolean;
  checked?: boolean;
  disabled?: boolean;
  onPress(): void;
}) {
  const color = disabled ? colors.foregroundMuted : active ? colors.accent : colors.foreground;
  return (
    <Pressable
      accessibilityRole={accessibilityRole}
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled, checked }}
      disabled={disabled}
      onPress={onPress}
      hitSlop={4}
      style={({ pressed }) => ({
        flexDirection: "row",
        alignItems: "center",
        gap: 4,
        minHeight: 28,
        minWidth: 28,
        justifyContent: "center",
        paddingHorizontal: compact ? 6 : 8,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: active ? colors.accent : colors.border,
        backgroundColor: pressed ? colors.surface2 : colors.surface0,
        opacity: disabled ? 0.5 : 1,
      })}
    >
      <Icon name={icon} size={14} color={color} />
      {compact ? null : <Text style={{ color, fontSize: 12, fontWeight: "500" }}>{label}</Text>}
    </Pressable>
  );
}

function Banner({
  colors,
  tone,
  icon,
  message,
  actionLabel,
  onAction,
}: {
  colors: Colors;
  tone: string;
  icon: string;
  message: string;
  actionLabel: string;
  onAction(): void;
}) {
  return (
    <View
      accessibilityRole="alert"
      style={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingHorizontal: 12,
        paddingVertical: 6,
        backgroundColor: colors.surface2,
        borderBottomWidth: 1,
        borderBottomColor: colors.border,
        borderLeftWidth: 3,
        borderLeftColor: tone,
      }}
    >
      <Icon name={icon} size={14} color={tone} />
      <Text numberOfLines={2} style={{ flex: 1, color: colors.foreground, fontSize: 12 }}>
        {message}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={actionLabel}
        onPress={onAction}
        hitSlop={6}
        style={({ pressed }) => ({
          paddingHorizontal: 8,
          paddingVertical: 4,
          borderRadius: 4,
          backgroundColor: pressed ? colors.surface1 : "transparent",
        })}
      >
        <Text style={{ color: colors.accent, fontSize: 12, fontWeight: "600" }}>{actionLabel}</Text>
      </Pressable>
    </View>
  );
}

function Notice({
  colors,
  icon,
  iconColor,
  title,
  message,
  actionLabel,
  onAction,
}: {
  colors: Colors;
  icon: string;
  iconColor: string;
  title: string;
  message: string;
  actionLabel: string;
  onAction(): void;
}) {
  return (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 10 }}>
      <Icon name={icon} size={28} color={iconColor} />
      <Text style={{ color: colors.foreground, fontSize: 15, fontWeight: "600", textAlign: "center" }}>{title}</Text>
      <Text selectable style={{ color: colors.foregroundMuted, fontSize: 13, textAlign: "center", maxWidth: 420 }}>
        {message}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={actionLabel}
        onPress={onAction}
        style={({ pressed }) => ({
          marginTop: 4,
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          paddingHorizontal: 14,
          minHeight: 32,
          borderRadius: 6,
          backgroundColor: pressed ? colors.surface2 : colors.surface1,
          borderWidth: 1,
          borderColor: colors.border,
        })}
      >
        <Icon name="RefreshCw" size={14} color={colors.foreground} />
        <Text style={{ color: colors.foreground, fontSize: 13, fontWeight: "500" }}>{actionLabel}</Text>
      </Pressable>
    </View>
  );
}
