import { useState } from "react";
import { Text, View } from "react-native";
import { projectConfig, type Catalog, type ProjectConfig, type Workflow } from "../shared/builder";
import { catalogForProject } from "../shared/project-config";
import { FlowEditor, Library } from "./builder";
import { Action, Field, Section } from "./controls";
import { ProjectChoices } from "./projects";
import { useWorkflowTheme } from "./theme";
import { WorkflowPicker } from "./workflow-picker";
import { WorktreeSettings } from "./worktree-settings";

function VariableEditor({ value, save }: { value: ProjectConfig["variables"]; save: (value: ProjectConfig["variables"]) => void }) {
  const { styles, colors } = useWorkflowTheme();
  const [text, setText] = useState(JSON.stringify(value, null, 2));
  const [error, setError] = useState("");
  const apply = () => {
    try {
      const parsed = projectConfig.shape.variables.parse(JSON.parse(text));
      save(parsed);
      setText(JSON.stringify(parsed, null, 2));
      setError("");
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem));
    }
  };
  return <Section title="Project variables">
    <Text style={styles.muted}>Enter a JSON object with any project-specific values. For example, {JSON.stringify({ packageManager: "pnpm" })} makes {"{{project.packageManager}}"} expand to pnpm in agent instructions, skills, hooks, and node commands. Agents also receive the dictionary as task context. Do not store secrets here.</Text>
    <Field label="Variables (JSON)" value={text} edit={setText} multiline placeholder={'{\n  "packageManager": "npm",\n  "lintScript": "lint"\n}'} />
    {error && <Text accessibilityLiveRegion="polite" style={[styles.body, { color: colors.danger }]}>{error}</Text>}
    <View style={styles.row}>
      <Action label="Apply variables" icon="Check" onPress={apply} />
      <Action label="Reset text" quiet onPress={() => { setText(JSON.stringify(value, null, 2)); setError(""); }} />
    </View>
  </Section>;
}

export function ProjectConfiguration({ catalog, edit, hostId, cwd, wide, initialProjectId }: {
  catalog: Catalog; edit: (catalog: Catalog) => void; hostId: string; cwd?: string; wide: boolean; initialProjectId?: string;
}) {
  const { styles } = useWorkflowTheme();
  const [projectId, selectProject] = useState(initialProjectId ?? "");
  const [section, setSection] = useState<"defaults" | "library" | "workflows">("defaults");
  const [workflowId, selectWorkflow] = useState("");
  const config: ProjectConfig = catalog.projectConfigs.find(item => item.projectId === projectId)
    ?? { projectId, variables: {}, agents: [], skills: [], hooks: [], customNodes: [], workflows: [], checks: [] };
  const save = (next: ProjectConfig) => edit({ ...catalog, projectConfigs: [
    ...catalog.projectConfigs.filter(item => item.projectId !== projectId), next,
  ] });

  const available = catalog.workflows.filter(item => !item.projectId || item.projectId === projectId);
  const sharedWorkflow = available.find(item => item.id === workflowId);
  const workflowOverride = config.workflows.find(item => item.id === workflowId);
  const effectiveCatalog = projectId ? catalogForProject(catalog, projectId) : catalog;
  const setWorkflow = (next: Workflow) => {
    if (!sharedWorkflow) return;
    save({ ...config, workflows: [
      ...config.workflows.filter(item => item.id !== workflowId),
      { ...next, id: sharedWorkflow.id, projectId: sharedWorkflow.projectId, customized: true },
    ], checks: config.checks.filter(item => item.workflowId !== workflowId) });
  };
  const customizeWorkflow = () => {
    if (!sharedWorkflow) return;
    // Carry older per-node check commands into the editable project workflow.
    const unexpanded = { ...catalog, projectConfigs: catalog.projectConfigs.map(item => item.projectId === projectId
      ? { ...item, variables: {} } : item) };
    const initial = catalogForProject(unexpanded, projectId).workflows.find(item => item.id === workflowId) ?? sharedWorkflow;
    setWorkflow(initial);
  };

  return <View style={styles.stack}>
    <Section title="Project settings">
      <Text style={styles.muted}>Choose a Paseo project, then customize its variables, library items, and workflows. Changes here apply only to runs in that project. Run-only agent overrides take precedence.</Text>
      <ProjectChoices hostId={hostId} value={projectId} choose={id => { selectProject(id); selectWorkflow(""); }} />
    </Section>
    {projectId && <>
      <View style={styles.row}>
        <Action label="Project defaults" active={section === "defaults"} onPress={() => setSection("defaults")} />
        <Action label="Workflows" active={section === "workflows"} onPress={() => setSection("workflows")} />
        <Action label="Agents, skills, hooks & nodes" active={section === "library"} onPress={() => setSection("library")} />
      </View>
      {section === "defaults" && <>
        <VariableEditor key={projectId} value={config.variables} save={variables => save({ ...config, variables })} />
        <WorktreeSettings key={projectId} hostId={hostId} mode="project" selectedProjectId={projectId} />
      </>}
      {section === "library" && <Library key={projectId} catalog={effectiveCatalog} edit={edit} cwd={cwd} wide={wide}
        project={{ config, save }} />}
      {section === "workflows" && <Section title="Workflows in this project">
        <Text style={styles.muted}>Choose a workflow to override any of its settings, nodes, hooks, commands, inputs, or agent assignments for this project. Other projects keep the shared workflow.</Text>
        <WorkflowPicker workflows={available} selected={sharedWorkflow} choose={selectWorkflow} empty="No workflows are available in this project." />
        {sharedWorkflow && !workflowOverride && <Action label="Customize workflow for this project" icon="Pencil"
          onPress={customizeWorkflow} />}
        {sharedWorkflow && workflowOverride && <>
          <Action label="Use shared workflow settings" icon="RotateCcw" quiet onPress={() => save({ ...config,
            workflows: config.workflows.filter(item => item.id !== workflowId) })} />
          <FlowEditor key={`${projectId}/${workflowId}`} workflow={workflowOverride} catalog={effectiveCatalog}
            hostId={hostId} wide={wide} lockScope edit={setWorkflow} />
        </>}
      </Section>}
    </>}
  </View>;
}
