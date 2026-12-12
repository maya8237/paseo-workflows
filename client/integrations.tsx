import { useEffect, useState } from "react";
import { Text } from "react-native";
import { useRpc, useSettings } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsRow, SettingsSection } from "@getpaseo/plugin/client/ui";
import { forges, integrationIssue, integrationSettings, tokenStatus, type Forge, type IntegrationCredentials } from "../shared/integrations";
import { Action, ToggleControl } from "./controls";
import { useWorkflowTheme } from "./theme";

export function IntegrationSettings() {
  const settings = useSettings(integrationSettings);
  const { credentials, checking, unavailable, refresh } = useIntegrationCredentials();
  const { styles } = useWorkflowTheme();

  return <SettingsSection title="Integrations" info="Git delivery integrations require credentials on this Paseo host. Changes apply to new runs. Fetch context uses MCPs configured in the selected agent provider."
    trailing={<Action label="Refresh credentials" icon="RefreshCw" quiet disabled={checking} onPress={refresh} />}>
    {settings.status === "loading" && <Text style={styles.muted}>Loading integrations…</Text>}
    {settings.status === "ready" && (["github", "gitlab"] as const).map(forge => {
      const variables = forges[forge].tokenVariables.join(" or ");
      const detected = credentials?.[forge] === true;
      const status = checking ? "Checking credentials" : unavailable ? "Credential status unavailable"
        : detected ? "API token configured" : "API token missing";
      const hostname = forge === "gitlab" ? " For self-managed GitLab, set GITLAB_HOST to its hostname and port if needed."
        : " This integration uses github.com.";
      return <SettingsRow key={forge} label={forges[forge].name}
        hint={`${status}. Sign in with ${forges[forge].cli} on the Paseo host or set ${variables}.${hostname}`}>
        <ToggleControl label={forges[forge].name} value={detected && settings.values[forge]}
          disabled={settings.saving || checking || unavailable || !detected}
          edit={enabled => { if (detected) void settings.save({ ...settings.values, [forge]: enabled }, settings.revision); }} />
      </SettingsRow>;
    })}
    {(settings.status === "error" || settings.status === "invalid" || settings.saveError) &&
      <SettingsAction label={settings.saveError || (settings.status === "error" || settings.status === "invalid"
        ? settings.error : "Integration settings are unavailable.")} actionLabel="Reload"
        onPress={() => void settings.reload()} />}
  </SettingsSection>;
}

export function useIntegrationCredentials() {
  const readTokens = useRpc(tokenStatus);
  const [credentials, setCredentials] = useState<IntegrationCredentials>();
  const [checking, setChecking] = useState(true);
  const [unavailable, setUnavailable] = useState(false);
  const [request, refreshTokens] = useState(0);

  useEffect(() => {
    let active = true;
    void readTokens({}).then(
      values => { if (active) { setCredentials(values); setUnavailable(false); setChecking(false); } },
      () => { if (active) { setCredentials(undefined); setUnavailable(true); setChecking(false); } },
    );
    return () => { active = false; };
  }, [readTokens, request]);

  const refresh = () => {
    setChecking(true);
    refreshTokens(previous => previous + 1);
  };
  return { credentials, checking, unavailable, refresh };
}

export function WorkflowIntegrationWarning({ kinds }: { kinds: readonly ("default" | "git" | Forge)[] }) {
  const settings = useSettings(integrationSettings);
  const { credentials } = useIntegrationCredentials();
  const { styles, colors } = useWorkflowTheme();
  const issue = settings.status === "ready" && kinds.map(kind => integrationIssue(kind, settings.values, credentials)).find(Boolean);
  return issue ? <Text accessibilityLiveRegion="polite" style={[styles.body, { color: colors.danger }]}>{issue}</Text> : null;
}
