import { Text } from "react-native";
import { useSettings } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsSection, SettingsSwitch } from "@getpaseo/plugin/client/ui";
import { appearance, useWorkflowTheme } from "./theme";

export function AppearanceSettings() {
  const settings = useSettings(appearance);
  const { styles } = useWorkflowTheme();
  return <SettingsSection title="Appearance">
    {settings.status === "loading" && <Text style={styles.muted}>Loading appearance…</Text>}
    {settings.status === "ready" && <SettingsSwitch label="Pink accents"
      hint="Use pink for outlines, icons, and small controls. Surfaces and text follow Paseo’s theme."
      value={settings.values.pinkAccents} disabled={settings.saving}
      error={settings.saveError} onValueChange={pinkAccents => void settings.save({ pinkAccents }, settings.revision)} />}
    {(settings.status === "error" || settings.status === "invalid") && <SettingsAction label={settings.error}
      actionLabel="Retry" onPress={() => void settings.reload()} />}
  </SettingsSection>;
}
