import { Text } from "react-native";
import { useSettings } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsRow, SettingsSection } from "@getpaseo/plugin/client/ui";
import { agentToolsSettings } from "../shared/catalog";
import { ToggleControl } from "./controls";
import { useWorkflowTheme } from "./theme";

const label = "Allow agents to manage workflows";

export function AgentToolsSettings() {
  const settings = useSettings(agentToolsSettings);
  const { styles } = useWorkflowTheme();
  return <SettingsSection title="Agent tools">
    {settings.status === "loading" && <Text style={styles.muted}>Loading agent tools…</Text>}
    {settings.status === "ready" && <SettingsRow label={label}
      hint="New Paseo chats with supported providers can edit workflows and manage runs across projects on this host."
      error={settings.saveError}>
      <ToggleControl label={label} value={settings.values.enabled} disabled={settings.saving}
        edit={enabled => void settings.save({ enabled }, settings.revision)} />
    </SettingsRow>}
    {(settings.status === "error" || settings.status === "invalid") &&
      <SettingsAction label={settings.error} actionLabel="Reload" onPress={() => void settings.reload()} />}
  </SettingsSection>;
}
