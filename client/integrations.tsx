import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import { useRpc, useSettings } from "@getpaseo/plugin/client";
import { SettingsAction, SettingsRow, SettingsSection } from "@getpaseo/plugin/client/ui";
import { atlassianServices, forges, integrationHost, integrationIssue, integrationSettings, tokenStatus, type AtlassianService, type Forge, type IntegrationCredentials } from "../shared/integrations";
import { Action, Field, ToggleControl } from "./controls";
import { useWorkflowTheme } from "./theme";

export function IntegrationSettings() {
  const settings = useSettings(integrationSettings);
  const { credentials, checking, unavailable, refresh } = useIntegrationCredentials();
  const { styles } = useWorkflowTheme();

  return <SettingsSection title="Integrations" info="Integrations require credentials on this Paseo host. Changes apply to new runs."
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
    {settings.status === "ready" && (["jira", "confluence"] as const).map(service =>
      <AtlassianSettings key={service} service={service} host={settings.values[service]?.host ?? ""}
        enabled={settings.values[service]?.enabled ?? false} saving={settings.saving}
        detected={credentials?.[service]} checking={checking} unavailable={unavailable}
        save={(host, enabled) => void settings.save({ ...settings.values, [service]: { host, enabled } }, settings.revision)} />)}
    {(settings.status === "error" || settings.status === "invalid" || settings.saveError) &&
      <SettingsAction label={settings.saveError || (settings.status === "error" || settings.status === "invalid"
        ? settings.error : "Integration settings are unavailable.")} actionLabel="Reload"
        onPress={() => void settings.reload()} />}
  </SettingsSection>;
}

function AtlassianSettings({ service, host, enabled, saving, detected, checking, unavailable, save }: {
  service: AtlassianService; host: string; enabled: boolean; saving: boolean;
  detected?: boolean; checking: boolean; unavailable: boolean; save: (host: string, enabled: boolean) => void;
}) {
  const { styles } = useWorkflowTheme();
  const [draft, setDraft] = useState(host);
  useEffect(() => setDraft(host), [host]);
  const { name, tokenVariable, emailVariable } = atlassianServices[service];
  const valid = integrationHost.safeParse(draft).success && (!enabled || Boolean(draft.trim()));
  const status = checking ? "Checking credentials" : unavailable ? "Credential status unavailable"
    : detected ? "API token configured" : "API token missing";
  return <SettingsRow label={name} hint={`${status}. Optional read-only tools for workflow agents. Set ${tokenVariable} and ${emailVariable} for Cloud, or only ${tokenVariable} for a self-managed bearer token.`}>
    <View style={{ gap: 8 }}>
      <ToggleControl label={name} value={enabled} disabled={saving || !host || checking || unavailable || (!enabled && !detected)}
        edit={value => save(host, value)} />
      <Field label={`${name} host`} value={draft} edit={setDraft}
        placeholder={service === "jira" ? "https://example.atlassian.net" : "https://example.atlassian.net/wiki"}
        hint="HTTPS base URL, including any context path. Save the host before enabling." />
      {!valid && <Text style={styles.muted}>Enter a valid HTTPS base URL. Enabled integrations require a host.</Text>}
      <Action label={`Save ${name} host`} disabled={saving || !valid || draft === host}
        onPress={() => save(draft.trim(), enabled)} />
    </View>
  </SettingsRow>;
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

export function WorkflowIntegrationWarning({ kinds }: { kinds: readonly ("default" | Forge)[] }) {
  const settings = useSettings(integrationSettings);
  const { credentials } = useIntegrationCredentials();
  const { styles, colors } = useWorkflowTheme();
  const issue = settings.status === "ready" && kinds.map(kind => integrationIssue(kind, settings.values, credentials)).find(Boolean);
  return issue ? <Text accessibilityLiveRegion="polite" style={[styles.body, { color: colors.danger }]}>{issue}</Text> : null;
}
