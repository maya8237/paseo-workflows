import { createContext, useContext, useMemo, type ReactNode } from "react";
import { defineSettings } from "@getpaseo/plugin";
import { useSettings, type PluginHostProps } from "@getpaseo/plugin/client";
import { Platform, StyleSheet, type ViewStyle } from "react-native";
import { z } from "zod";

type PaseoTheme = PluginHostProps["theme"];

export const appearance = defineSettings({
  id: "appearance", scope: "device", version: 1, schema: z.object({ pinkAccents: z.boolean().default(false) }),
});

function createTheme(theme: PaseoTheme, pink: boolean) {
  const host = theme.colors;
  const colors = {
    background: host.surface0,
    panel: host.surface1,
    border: host.border,
    field: host.surface2,
    text: host.foreground,
    muted: host.foregroundMuted,
    accent: pink ? "#d43b86" : host.foregroundMuted,
    accentText: host.foreground,
    accentSoft: host.surface2,
    primary: host.surface2,
    onPrimary: host.foreground,
    danger: host.statusDanger,
    success: host.statusSuccess,
    control: host.foregroundMuted,
    switchOn: "#4b765c",
    switchOff: "#7a5053",
    switchThumb: "#dedfda",
    canvas: host.surface0,
    dots: host.border,
    wire: pink ? "#d43b86" : host.foregroundMuted,
    bypass: pink ? "#e8a6c6" : host.border,
    halo: host.surface2,
  };
  const focus = Platform.select({ web: { outlineColor: colors.accent } as ViewStyle });
  const styles = StyleSheet.create({
    section: { gap: 14, padding: 18, borderRadius: 14, backgroundColor: colors.panel, borderColor: colors.border, borderWidth: 1 },
    stack: { gap: 12 },
    row: { flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" },
    split: { flexDirection: "row", gap: 14, alignItems: "flex-start" },
    title: { color: colors.text, fontSize: 23, fontWeight: "700", letterSpacing: -0.65 },
    heading: { color: colors.text, fontSize: 16, fontWeight: "700", letterSpacing: -0.2 },
    body: { color: colors.text, fontSize: 13, lineHeight: 19 },
    muted: { color: colors.muted, fontSize: 12, lineHeight: 17 },
    caption: { color: colors.muted, fontSize: 11, fontWeight: "600", letterSpacing: 0.5 },
    input: { color: colors.text, backgroundColor: colors.field, borderColor: colors.border, borderWidth: 1,
      borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, minHeight: 37, fontSize: 13 },
  });
  return { colors, styles, focus };
}

const ThemeContext = createContext<ReturnType<typeof createTheme> | null>(null);

export function WorkflowTheme({ theme, children }: { theme: PaseoTheme; children: ReactNode }) {
  const settings = useSettings(appearance);
  const pink = settings.status === "ready" && settings.values.pinkAccents;
  const value = useMemo(() => createTheme(theme, pink), [theme, pink]);
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useWorkflowTheme() {
  const theme = useContext(ThemeContext);
  if (!theme) throw new Error("The Paseo theme is unavailable.");
  return theme;
}
