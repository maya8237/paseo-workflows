import { useState } from "react";
import { ScrollView, Text, View } from "react-native";
import { useWorkspace, useWorkspaceLayout, useWorkspaces, type PluginScreenProps, type WorkspaceRef } from "@getpaseo/plugin/client";
import { Action } from "./controls";
import { useWorkflowTheme } from "./theme";

function WorkspaceLink({ workspace, open }: {
  workspace: WorkspaceRef; open: (ref: WorkspaceRef) => void;
}) {
  const { colors, styles } = useWorkflowTheme();
  const snapshot = useWorkspace(workspace);
  const layout = useWorkspaceLayout(workspace.id);
  const [error, setError] = useState("");
  if (!snapshot) return null;

  const show = () => {
    try {
      layout.open({ panelId: "workflows" });
      open(workspace);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem));
    }
  };

  return <View style={[styles.section, { gap: 8 }]}>
    <Text style={styles.heading}>{snapshot.title ?? snapshot.name}</Text>
    <Text style={styles.muted}>{snapshot.projectDisplayName}</Text>
    <View style={styles.row}><Action label="Open workflows" icon="Workflow" onPress={show} /></View>
    {error && <Text accessibilityLiveRegion="polite" style={[styles.body, { color: colors.danger }]}>{error}</Text>}
  </View>;
}

export function WorkflowLauncher({ host, navigation }: PluginScreenProps) {
  const { colors, styles } = useWorkflowTheme();
  const workspaces = useWorkspaces({
    hosts: [host.id], where: workspace => !workspace.background && !workspace.archivingAt, orderBy: "name",
  });
  return <ScrollView style={{ flex: 1, backgroundColor: colors.background }} contentContainerStyle={{ padding: 20, gap: 12 }}>
    <Text style={styles.title}>Choose a workspace</Text>
    {!workspaces.length && <Text style={styles.body}>Create a Paseo workspace to open its workflows.</Text>}
    {workspaces.map(workspace => <WorkspaceLink key={workspace.key} workspace={workspace}
      open={ref => navigation?.openWorkspace({ workspaceId: ref.id, serverId: ref.hostId })} />)}
  </ScrollView>;
}
