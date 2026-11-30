import type { PluginButtonIconProps } from "@getpaseo/plugin/client";
import type { ComponentType } from "react";
import { Text, View } from "react-native";
import { resolveProjectName, type ContextInfo } from "../shared/context-format";
import { appearanceOf, colorKey, projectInitial, projectSwatch, type Appearance } from "../shared/project-color";

export interface ProjectSwatchProps {
  /** Normalized color key, see `colorKey`. */
  colorKey: string;
  initial: string;
  size: number;
  appearance: Appearance;
}

/** Rounded square in the project's color with its initial. Plain views, so it renders on every platform. */
export function ProjectSwatch({ colorKey: key, initial, size, appearance }: ProjectSwatchProps) {
  const swatch = projectSwatch(key, appearance);
  const side = Math.max(10, Math.round(size));
  return (
    <View
      accessible={false}
      style={{
        width: side,
        height: side,
        borderRadius: Math.max(3, Math.round(side * 0.28)),
        backgroundColor: swatch.fill,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      {side >= 12 ? (
        <Text
          allowFontScaling={false}
          style={{
            color: swatch.ink,
            fontSize: Math.round(side * 0.62),
            lineHeight: side,
            fontWeight: "700",
            textAlign: "center",
            includeFontPadding: false,
          }}
        >
          {initial}
        </Text>
      ) : null}
    </View>
  );
}

export type ProjectIcon = ComponentType<PluginButtonIconProps>;

/** Context fields that pick the swatch: color key and initial. */
export function swatchIdentity(info: ContextInfo): { key: string; initial: string } {
  const name = resolveProjectName(info);
  return { key: colorKey(info.projectName, name), initial: projectInitial(name) };
}

/**
 * Returns one icon component per project, so a button whose project did not change keeps the same
 * icon and is not re-rendered. The component picks light or dark tones from the surface it sits on.
 */
export function createProjectIconCache(): (info: ContextInfo) => ProjectIcon {
  const cache = new Map<string, ProjectIcon>();
  return (info) => {
    const { key, initial } = swatchIdentity(info);
    const cacheKey = `${key}\u0000${initial}`;
    const cached = cache.get(cacheKey);
    if (cached) return cached;
    const Icon: ProjectIcon = ({ size, theme }) => (
      <ProjectSwatch colorKey={key} initial={initial} size={size} appearance={appearanceOf(theme.colors.surface0)} />
    );
    Icon.displayName = `ProjectIcon(${key || "unknown"})`;
    cache.set(cacheKey, Icon);
    return Icon;
  };
}
