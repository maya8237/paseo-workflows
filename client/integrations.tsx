import { useEffect, useState } from "react";
import { Text } from "react-native";
import { useRpc, useSettings } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsRow, SettingsSection } from "@getpaseo/plugin/client/ui";
import { forges, integrationSettings, tokenStatus, type Integrations } from "../shared/integrations";
import { Action, ToggleControl } from "./controls";
import { useWorkflowTheme } from "./theme";

export function IntegrationSettings() {
  const settings = useSettings(integrationSettings);
  const readTokens = useRpc(tokenStatus);
  const [tokens, setTokens] = useState<Integrations | "unavailable">();
  const [refresh, refreshTokens] = useState(0);
  const { styles } = useWorkflowTheme();

  useEffect(() => {
    let active = true;
    void readTokens({}).then(
      status => { if (active) setTokens(status); },
      () => { if (active) setTokens("unavailable"); },
    );
    return () => { active = false; };
  }, [readTokens, refresh]);

  return <SettingsSection title="Integrations" info="Changes apply to new runs on this Paseo host."
    trailing={<Action label="Refresh credentials" icon="RefreshCw" quiet disabled={!tokens} onPress={() => {
      setTokens(undefined);
      refreshTokens(previous => previous + 1);
    }} />}>
    {settings.status === "loading" && <Text style={styles.muted}>Loading integrations…</Text>}
    {settings.status === "ready" && (["github", "gitlab"] as const).map(forge => {
      const variables = forges[forge].tokenVariables.join(" or ");
      const status = tokens === "unavailable" ? "Token status unavailable" : !tokens ? "Checking token"
        : tokens[forge] ? "API token configured" : "API token missing";
      return <SettingsRow key={forge} label={forges[forge].name}
        hint={`${status}. Sign in with ${forges[forge].cli} on the Paseo host or set ${variables}.`}>
        <ToggleControl label={forges[forge].name} value={settings.values[forge]} disabled={settings.saving}
          edit={enabled => void settings.save({ ...settings.values, [forge]: enabled }, settings.revision)} />
      </SettingsRow>;
    })}
    {(settings.status === "error" || settings.status === "invalid" || settings.saveError) &&
      <SettingsAction label={settings.saveError || (settings.status === "error" || settings.status === "invalid"
        ? settings.error : "Integration settings are unavailable.")} actionLabel="Reload"
        onPress={() => void settings.reload()} />}
  </SettingsSection>;
}
