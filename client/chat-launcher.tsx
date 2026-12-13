import { useState } from "react";
import { Text, View } from "react-native";
import { useComposer, useWorkspace, useWorkspaces, type WorkspaceRef } from "@getpaseo/plugin/client";
import { Action } from "./controls";
import { useWorkflowTheme } from "./theme";

function WorkspaceChoice({ item, choose }: { item: WorkspaceRef; choose: (id: string) => void }) {
  const workspace = useWorkspace(item);
  return <Action label={workspace?.title ?? workspace?.name ?? item.id} icon="PanelsTopLeft" onPress={() => choose(item.id)} />;
}

export function ChatWorkflowLauncher({ hostId, open }: {
  hostId: string; open: (workspaceId: string, objective: string) => void;
}) {
  const { styles } = useWorkflowTheme();
  const composer = useComposer();
  const workspaces = useWorkspaces({ hosts: [hostId] });
  const [choosing, setChoosing] = useState(false);
  if (composer.context === "new-workspace" || !workspaces.length) return null;
  const launch = (workspaceId: string) => { open(workspaceId, composer.prompt); setChoosing(false); };
  return <View style={{ gap: 6 }}>
    <View style={styles.row}>
      <Action label="Run with workflow" icon="Workflow" quiet onPress={() => {
        if (workspaces.length === 1) launch(workspaces[0].id);
        else setChoosing(value => !value);
      }} />
    </View>
    {choosing && <View style={styles.row}>
      <Text style={styles.muted}>Choose a workspace:</Text>
      {workspaces.map(item => <WorkspaceChoice key={item.key} item={item} choose={launch} />)}
    </View>}
  </View>;
}
