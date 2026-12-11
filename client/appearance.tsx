import { Text } from "react-native";
import { useSettings } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsRow, SettingsSection } from "@getpaseo/plugin/client/ui";
import { ToggleControl } from "./controls";
import { appearance, useWorkflowTheme } from "./theme";

export function AppearanceSettings() {
  const settings = useSettings(appearance);
  const { styles } = useWorkflowTheme();
  return <SettingsSection title="Appearance">
    {settings.status === "loading" && <Text style={styles.muted}>Loading appearance…</Text>}
    {settings.status === "ready" && <SettingsRow label="Pink accents"
      hint="Use pink for selection outlines and small accents." error={settings.saveError}>
      <ToggleControl label="Pink accents" value={settings.values.pinkAccents} disabled={settings.saving}
        edit={pinkAccents => void settings.save({ pinkAccents }, settings.revision)} />
    </SettingsRow>}
    {(settings.status === "error" || settings.status === "invalid") && <SettingsAction label={settings.error}
      actionLabel="Retry" onPress={() => void settings.reload()} />}
  </SettingsSection>;
}
