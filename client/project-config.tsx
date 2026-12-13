import { useState } from "react";
import { Text, View } from "react-native";
import { stageLabel, type AgentConfig, type Catalog, type Command } from "../shared/builder";
import { AgentFields } from "./agent-fields";
import { Action, Field, Section } from "./controls";
import { ProjectChoices } from "./projects";
import { useWorkflowTheme } from "./theme";

export function ProjectConfiguration({ catalog, edit, hostId, cwd }: {
  catalog: Catalog; edit: (catalog: Catalog) => void; hostId: string; cwd?: string;
}) {
  const { styles } = useWorkflowTheme();
  const [projectId, selectProject] = useState("");
  const [agentId, selectAgent] = useState("");
  const [checkKey, selectCheck] = useState("");
  const config = catalog.projectConfigs.find(item => item.projectId === projectId)
    ?? { projectId, agents: [], checks: [] };
  const save = (next: typeof config) => edit({ ...catalog, projectConfigs: [
    ...catalog.projectConfigs.filter(item => item.projectId !== projectId), next,
  ] });
  const agent = catalog.agents.find(item => item.id === agentId);
  const override = config.agents.find(item => item.id === agentId);
  const setAgent = (next: AgentConfig) => save({ ...config, agents: [
    ...config.agents.filter(item => item.id !== next.id), next,
  ] });
  const checks = catalog.workflows.flatMap(workflow => (workflow.graph
    ? workflow.graph.nodes.filter(node => node.kind === "step" && ["check", "final"].includes(node.step.stage))
      .map(node => ({ workflowId: workflow.id, nodeId: node.id, label: `${workflow.name} / ${node.name ?? stageLabel(node.step.stage)}` }))
    : workflow.steps.filter(step => ["check", "final"].includes(step.stage))
      .map(step => ({ workflowId: workflow.id, nodeId: step.stage, label: `${workflow.name} / ${stageLabel(step.stage)}` }))));
  const selected = checks.find(item => `${item.workflowId}/${item.nodeId}` === checkKey);
  const check = config.checks.find(item => `${item.workflowId}/${item.nodeId}` === checkKey);
  const setCommands = (commands: Command[]) => {
    if (!selected) return;
    save({ ...config, checks: [
      ...config.checks.filter(item => `${item.workflowId}/${item.nodeId}` !== checkKey),
      { workflowId: selected.workflowId, nodeId: selected.nodeId, commands },
    ] });
  };
  return <View style={styles.stack}>
    <Section title="Project configuration">
      <Text style={styles.muted}>Use one workflow across projects with different agent instructions, models, skills, and check commands. A run’s own agent settings take precedence.</Text>
      <ProjectChoices hostId={hostId} value={projectId} choose={id => { selectProject(id); selectAgent(""); selectCheck(""); }} />
    </Section>
    {projectId && <>
      <Section title="Agents in this project">
        <View style={styles.row}>{catalog.agents.filter(item => !item.hidden).map(item =>
          <Action key={item.id} label={config.agents.some(entry => entry.id === item.id) ? `${item.name} · Project settings` : item.name}
            active={agentId === item.id} onPress={() => selectAgent(item.id)} />)}</View>
        {agent && <>
          <AgentFields key={`${projectId}/${agentId}`} value={override ?? agent} skills={catalog.skills} cwd={cwd}
            edit={setAgent} />
          {override && <Action label="Use library agent settings" icon="RotateCcw" quiet
            onPress={() => save({ ...config, agents: config.agents.filter(item => item.id !== agentId) })} />}
        </>}
      </Section>
      <Section title="Check commands in this project">
        <Text style={styles.muted}>Choose a Run checks or Final checks node, then set the commands for this project. For example: npm with arguments run and lint.</Text>
        <View style={styles.row}>{checks.map(item => <Action key={`${item.workflowId}/${item.nodeId}`}
          label={item.label} active={checkKey === `${item.workflowId}/${item.nodeId}`}
          onPress={() => selectCheck(`${item.workflowId}/${item.nodeId}`)} />)}</View>
        {selected && <>
          {(check?.commands ?? []).map((command, index) => <View key={index} style={styles.section}>
            <Field label="Executable" value={command.executable} edit={executable => setCommands(check!.commands.map((item, at) => at === index ? { ...item, executable } : item))} placeholder="npm" />
            <Field label="Arguments, one per line" value={command.args.join("\n")} multiline
              edit={args => setCommands(check!.commands.map((item, at) => at === index ? { ...item, args: args ? args.split("\n") : [] } : item))} placeholder={"run\nlint"} />
            <Field label="Timeout in seconds" value={String(command.timeoutSeconds)} numeric
              edit={timeout => setCommands(check!.commands.map((item, at) => at === index ? { ...item, timeoutSeconds: Number(timeout) } : item))} />
            <Action label="Remove command" onPress={() => setCommands(check!.commands.filter((_, at) => at !== index))} />
          </View>)}
          <View style={styles.row}>
            <Action label="Add command" icon="Plus" onPress={() => setCommands([...(check?.commands ?? []), { executable: "npm", args: ["run", "lint"], timeoutSeconds: 120 }])} />
            {check && <Action label="Use workflow commands" icon="RotateCcw" quiet onPress={() =>
              save({ ...config, checks: config.checks.filter(item => `${item.workflowId}/${item.nodeId}` !== checkKey) })} />}
          </View>
        </>}
      </Section>
    </>}
  </View>;
}
