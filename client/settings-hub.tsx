import { useState } from "react";
import { Text, View } from "react-native";
import type { Catalog } from "../shared/builder";
import { Action, Section } from "./controls";
import { ProjectConfiguration } from "./project-config";
import { IntegrationSettings } from "./integrations";
import { WorktreeSettings } from "./worktree-settings";
import { AgentToolsSettings } from "./agent-tools-settings";
import { AppearanceSettings } from "./appearance";
import { useWorkflowTheme } from "./theme";

type SettingsArea = "project" | "host";

export function SettingsHub({ catalog, edit, hostId, cwd, wide, projectId }: {
  catalog: Catalog; edit: (catalog: Catalog) => void; hostId: string; cwd?: string; wide: boolean;
  projectId?: string;
}) {
  const { styles } = useWorkflowTheme();
  const [area, setArea] = useState<SettingsArea>(projectId ? "project" : "host");
  return <View style={styles.stack}>
    <Section title="Settings">
      <Text style={styles.muted}>Project variables and overrides use Save changes above. Worktree folders have their own Save button. Host switches save when changed.</Text>
      <View style={styles.row}>
        <Action label="Project" icon="FolderGit2" active={area === "project"} onPress={() => setArea("project")} />
        <Action label="Host" icon="Server" active={area === "host"} onPress={() => setArea("host")} />
      </View>
    </Section>
    <View style={[styles.stack, { display: area === "project" ? "flex" : "none" }]}>
      <ProjectConfiguration catalog={catalog} edit={edit} hostId={hostId} cwd={cwd}
        wide={wide} initialProjectId={projectId} />
    </View>
    <View style={[styles.stack, { display: area === "host" ? "flex" : "none" }]}>
      <IntegrationSettings />
      <WorktreeSettings hostId={hostId} mode="global" />
      <AgentToolsSettings />
      <AppearanceSettings />
    </View>
  </View>;
}
