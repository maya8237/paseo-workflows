import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import { useRpc } from "@getpaseo/plugin/client";
import { configurationRead, type Configuration } from "../shared/plugin-info";
import { Action, Section } from "./controls";
import { useWorkflowTheme } from "./theme";

export function Tools() {
  const read = useRpc(configurationRead);
  const { styles, colors } = useWorkflowTheme();
  const [configuration, setConfiguration] = useState<Configuration>();
  const [error, setError] = useState("");
  const [selected, select] = useState("");
  const reload = () => { void read({}).then(value => { setConfiguration(value); setError(""); })
    .catch(problem => setError(problem instanceof Error ? problem.message : String(problem))); };
  useEffect(reload, [read]);
  return <View style={styles.stack}>
    <Section title="Plugin tools">
      <Text style={styles.body}>These are structured tools available to new interactive Paseo chats when agent management is enabled. Tool names are not shell commands. Workflow agents use MCP tools configured in their selected provider.</Text>
      <Text style={styles.muted}>For Jira, Confluence, or other services, configure an MCP server in Codex or Claude. Their tool names and availability appear in that provider’s agent session, outside this plugin’s inventory.</Text>
      <Action label="Refresh tools and settings" icon="RefreshCw" onPress={reload} />
      {error && <Text style={[styles.body, { color: colors.danger }]}>{error}</Text>}
      {!configuration && !error && <Text style={styles.muted}>Loading tools…</Text>}
      {configuration?.tools.map(tool => <View key={tool.name} style={{ gap: 8 }}>
        <Action label={`${tool.name}${tool.enabled ? "" : " · Disabled"}`} icon="Wrench" active={selected === tool.name}
          onPress={() => select(selected === tool.name ? "" : tool.name)} />
        <Text style={styles.body}>{tool.description}</Text>
        {selected === tool.name && <>
          <Text style={styles.caption}>ARGUMENT SCHEMA</Text>
          <Text selectable style={styles.muted}>{JSON.stringify(tool.inputSchema, null, 2)}</Text>
        </>}
      </View>)}
    </Section>
    {configuration && <>
      <Section title="Settings and integrations">
        {configuration.settings.map(setting => <View key={setting.id} style={{ gap: 4 }}>
          <Text style={styles.heading}>{setting.id} · {setting.scope}</Text>
          <Text style={styles.muted}>{setting.location} · {setting.status}</Text>
          {setting.values && <Text selectable style={styles.body}>{JSON.stringify(setting.values, null, 2)}</Text>}
        </View>)}
        <Text style={styles.muted}>GitHub credentials: {configuration.credentials.github ? "configured" : "missing"}. GitLab credentials: {configuration.credentials.gitlab ? "configured" : "missing"}.</Text>
      </Section>
      <Section title="How the plugin works"><Text selectable style={styles.body}>{configuration.guide}</Text></Section>
    </>}
  </View>;
}
