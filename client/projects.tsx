import { Text, View } from "react-native";
import { useProject, useProjects, type ProjectRef } from "@getpaseo/plugin/client";
import { Action } from "./controls";
import { useWorkflowTheme } from "./theme";

export function useSelectedProject(hostId: string, projectId?: string) {
  const projects = useProjects({ hosts: [hostId] });
  return useProject(projects.find(project => project.id === projectId) ?? { kind: "project", id: "", key: "", hostId });
}

function ProjectOption({ project, selected, choose }: {
  project: ProjectRef; selected: boolean; choose: (id: string) => void;
}) {
  const snapshot = useProject(project);
  return snapshot && <Action label={snapshot.displayName} icon="FolderGit2" active={selected}
    onPress={() => choose(project.id)} />;
}

export function ProjectChoices({ hostId, value, choose }: {
  hostId: string; value?: string; choose: (id: string) => void;
}) {
  const { styles } = useWorkflowTheme();
  const projects = useProjects({ hosts: [hostId], orderBy: "displayName" });
  return projects.length
    ? <View style={styles.row}>{projects.map(project => <ProjectOption key={project.key}
      project={project} selected={project.id === value} choose={choose} />)}</View>
    : <Text style={styles.muted}>No Paseo projects on this host.</Text>;
}
