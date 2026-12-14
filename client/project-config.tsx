import { useState } from "react";
import { Text, View } from "react-native";
import { projectConfig, type AgentConfig, type Catalog, type ProjectConfig, type Workflow } from "../shared/builder";
import { catalogForProject } from "../shared/project-config";
import { AgentFields } from "./agent-fields";
import { FlowEditor } from "./builder";
import { Action, Field, Section } from "./controls";
import { ProjectChoices } from "./projects";
import { useWorkflowTheme } from "./theme";
import { WorkflowPicker } from "./workflow-picker";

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

export function ProjectConfiguration({ catalog, edit, hostId, cwd, wide }: {
  catalog: Catalog; edit: (catalog: Catalog) => void; hostId: string; cwd?: string; wide: boolean;
}) {
  const { styles } = useWorkflowTheme();
  const [projectId, selectProject] = useState("");
  const [agentId, selectAgent] = useState("");
  const [workflowId, selectWorkflow] = useState("");
  const config: ProjectConfig = catalog.projectConfigs.find(item => item.projectId === projectId)
    ?? { projectId, variables: {}, agents: [], workflows: [], checks: [] };
  const save = (next: ProjectConfig) => edit({ ...catalog, projectConfigs: [
    ...catalog.projectConfigs.filter(item => item.projectId !== projectId), next,
  ] });

  const agent = catalog.agents.find(item => item.id === agentId);
  const agentOverride = config.agents.find(item => item.id === agentId);
  const setAgent = (next: AgentConfig) => save({ ...config, agents: [
    ...config.agents.filter(item => item.id !== next.id), next,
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
    <Section title="Project configuration">
      <Text style={styles.muted}>Set variables, agent settings, and complete workflow overrides for a project. Run-only agent overrides take precedence.</Text>
      <ProjectChoices hostId={hostId} value={projectId} choose={id => { selectProject(id); selectAgent(""); selectWorkflow(""); }} />
    </Section>
    {projectId && <>
      <VariableEditor key={projectId} value={config.variables} save={variables => save({ ...config, variables })} />
      <Section title="Agents in this project">
        <View style={styles.row}>{catalog.agents.filter(item => !item.hidden).map(item =>
          <Action key={item.id} label={config.agents.some(entry => entry.id === item.id) ? `${item.name} · Project settings` : item.name}
            active={agentId === item.id} onPress={() => selectAgent(item.id)} />)}</View>
        {agent && <>
          <AgentFields key={`${projectId}/${agentId}`} value={agentOverride ?? agent} skills={catalog.skills} cwd={cwd}
            edit={setAgent} />
          {agentOverride && <Action label="Use library agent settings" icon="RotateCcw" quiet
            onPress={() => save({ ...config, agents: config.agents.filter(item => item.id !== agentId) })} />}
        </>}
      </Section>
      <Section title="Workflows in this project">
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
      </Section>
    </>}
  </View>;
}
