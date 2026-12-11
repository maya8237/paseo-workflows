import { useState } from "react";
import { Pressable, Text, View } from "react-native";
import { Icon } from "@getpaseo/plugin/client/ui";
import { stepIcons, WorkflowCanvas } from "./canvas";
import {
  agentStages, commandStages, stageLabel, template, workflowAvailable, workflowNodes,
  type Agent, type Catalog, type Command, type Hook, type Skill, type Stage, type Step, type Workflow,
} from "../shared/builder";
import { Action, Checklist, Choices, Field, Section, Toggle } from "./controls";
import { useWorkflowTheme } from "./theme";
import { AgentFields } from "./agent-fields";
import { ProjectChoices } from "./projects";

export function makeId(items: { id: string }[], prefix: string) {
  let suffix = 1;
  while (items.some(item => item.id === `${prefix}-${suffix}`)) suffix++;
  return `${prefix}-${suffix}`;
}

const addOrRemove = (ids: string[], id: string) => ids.includes(id) ? ids.filter(value => value !== id) : [...ids, id];
const commandDefaults = (): Command => ({ executable: "", args: [], timeoutSeconds: 120 });
const replace = <T extends { id: string }>(items: T[], next: T): T[] =>
  items.map(item => item.id === next.id ? next : item);

function CommandFields({ item, edit }: { item: Command; edit: (next: Command) => void }) {
  const { styles } = useWorkflowTheme();
  return (
    <View style={styles.stack}>
      <Field label="Executable" value={item.executable} edit={executable => edit({ ...item, executable })}
        hint="A command on the Paseo host’s PATH or an absolute executable path." placeholder="npm" />
      <Field label="Arguments, one per line" value={item.args.join("\n")}
        edit={value => edit({ ...item, args: value ? value.split("\n") : [] })} multiline
        hint="For npm run lint, put run and lint on separate lines." placeholder={"run\nlint"} />
      <Field label="Timeout in seconds" value={item.timeoutSeconds ? String(item.timeoutSeconds) : ""}
        edit={value => edit({ ...item, timeoutSeconds: Number(value) })} numeric />
    </View>
  );
}

export function FlowEditor({ workflow, catalog, edit, remove, copy, activeStep, wide, hostId }: {
  workflow: Workflow; catalog: Catalog; edit: (next: Workflow) => void; remove: () => void; copy: () => void;
  activeStep?: string; wide: boolean; hostId: string;
}) {
  const { colors, styles } = useWorkflowTheme();
  const [selected, select] = useState<Stage | null>(null);
  const [adding, setAdding] = useState(false);
  const [projectScope, setProjectScope] = useState(Boolean(workflow.projectId));
  const nodes = workflowNodes(workflow);
  const step = selected ? nodes.get(selected) : undefined;
  const callers = catalog.workflows.filter(item => workflowNodes(item).get("call")?.targetWorkflowId === workflow.id);
  const callTarget = catalog.workflows.find(item => item.id === nodes.get("call")?.targetWorkflowId);
  const updateStep = (next: Step) => edit({
    ...workflow, steps: workflow.steps.map(node => node.stage === next.stage ? next : node),
  });
  const addStep = (stage: Stage) => {
    const preset = stage === "call"
      ? { stage, enabled: true, agentId: null, targetWorkflowId: null, before: [], after: [], commands: [] }
      : template(workflow.kind, workflow.id, workflow.name).steps.find(node => node.stage === stage)!;
    const proposed = { ...preset, agentId: catalog.agents.find(agent => agent.id === preset.agentId)?.id ?? null };
    const added = workflowNodes({ ...workflow, steps: [...workflow.steps, proposed] }).ordered;
    edit({ ...workflow, steps: added });
    select(stage);
    setAdding(false);
  };
  return (
    <View style={wide ? styles.split : styles.stack}>
      <View style={[{ borderRadius: 14, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.panel,
        overflow: "hidden" }, wide && { flex: 1, minWidth: 0 }]}>
        <View style={[styles.row, { paddingHorizontal: 14, paddingVertical: 10, justifyContent: "space-between",
          borderBottomWidth: 1, borderColor: colors.border }]}>
          <View style={[styles.row, { flexShrink: 1 }]}>
            <Icon name="Workflow" size={16} color={colors.accent} />
            <Text style={[styles.heading, { flexShrink: 1 }]} numberOfLines={1}>{workflow.name}</Text>
            {!workflow.enabled && <Text style={styles.caption}>Off</Text>}
          </View>
          <View style={styles.row}>
            {nodes.available.length > 0 && <Action label="Add step" icon="Plus" quiet active={adding}
              onPress={() => setAdding(value => !value)} />}
            <Action label="Workflow settings" icon="Settings2" quiet active={!step} onPress={() => select(null)} />
          </View>
        </View>
        {adding && nodes.available.length > 0 && <View style={[styles.row, { padding: 12 }]}>
          {nodes.available.map(stage => <Action key={stage} label={stageLabel(stage, workflow.kind)} icon={stepIcons[stage]}
            onPress={() => addStep(stage)} />)}
        </View>}
        <WorkflowCanvas steps={nodes.ordered} kind={workflow.kind} agents={catalog.agents} callTarget={callTarget}
          selected={step?.stage} activeStep={activeStep} open={select} />
        <View style={[styles.row, { justifyContent: "space-between", paddingHorizontal: 15, paddingVertical: 10,
          borderTopWidth: 1, borderColor: colors.border }]}>
          <Text style={styles.muted}>{workflow.kind === "default" ? "Task workflow" : workflow.kind === "github" ? "GitHub delivery" : "GitLab delivery"}</Text>
          <Text style={styles.muted}>{nodes.ordered.filter(node => node.enabled).length} / {nodes.ordered.length} steps enabled</Text>
        </View>
      </View>
      <View style={[styles.stack, wide && { width: 246 }]}>
        {step ? (
          <View style={styles.section}>
            <View style={{ gap: 6 }}>
              <Text style={styles.caption}>STEP SETTINGS</Text>
              <View style={styles.row}>
                <Icon name={stepIcons[step.stage]} color={colors.accent} size={17} />
                <Text style={[styles.heading, { flexShrink: 1 }]}>{stageLabel(step.stage, workflow.kind)}</Text>
              </View>
            </View>
            <Toggle label="Step enabled" value={step.enabled} edit={enabled => updateStep({ ...step, enabled })} />
            {step.stage === "call" && <>
              <Text style={styles.muted}>Workflow to call after this one succeeds</Text>
              {callTarget && callTarget.kind !== "default" && !nodes.enabled("push") &&
                <Text style={styles.muted}>Enable Push here if this is the first workflow in the run.</Text>}
              <Choices items={catalog.workflows.filter(item => item.id !== workflow.id && workflowAvailable(item, workflow.projectId)).map(item => ({
                id: item.id, name: item.enabled ? item.name : `${item.name} (off)`,
              }))} selected={step.targetWorkflowId ? [step.targetWorkflowId] : []}
                empty="Create another workflow to use this step."
                change={targetWorkflowId => updateStep({ ...step, targetWorkflowId })} />
              {step.targetWorkflowId && !step.enabled && <Action label="Clear workflow"
                onPress={() => updateStep({ ...step, targetWorkflowId: null })} />}
            </>}
            {agentStages.has(step.stage) && <>
              <Text style={styles.muted}>Agent</Text>
              <Choices items={catalog.agents} selected={step.agentId ? [step.agentId] : []}
                empty="Add an agent in Library." change={agentId => updateStep({ ...step, agentId })} />
              {step.agentId && !step.enabled && <Action label="Detach agent" onPress={() => updateStep({ ...step, agentId: null })} />}
            </>}
            {commandStages.has(step.stage) && <>
              {step.commands.map((item, index) => (
                <View key={index} style={styles.section}>
                  <CommandFields item={item} edit={next => updateStep({
                    ...step, commands: step.commands.map((command, at) => at === index ? next : command),
                  })} />
                  <Action label="Remove command" onPress={() => updateStep({
                    ...step, commands: step.commands.filter((_, at) => at !== index),
                  })} />
                </View>
              ))}
              <Action label="Add command" onPress={() => updateStep({ ...step, commands: [...step.commands, commandDefaults()] })} />
            </>}
            <View style={{ gap: 8, borderTopWidth: 1, borderColor: colors.border, paddingTop: 12 }}>
              <Text style={styles.heading}>Hooks</Text>
              {catalog.hooks.length ? <>
                <Text style={styles.caption}>BEFORE STEP</Text>
                <Checklist items={catalog.hooks} selected={step.before}
                  change={id => updateStep({ ...step, before: addOrRemove(step.before, id) })} />
                <Text style={styles.caption}>AFTER STEP</Text>
                <Checklist items={catalog.hooks} selected={step.after}
                  change={id => updateStep({ ...step, after: addOrRemove(step.after, id) })} />
              </> : <Text style={styles.muted}>Create a hook under Library → Hooks.</Text>}
            </View>
            <Action label="Remove step" icon="Trash2" quiet danger onPress={() => {
              edit({ ...workflow, steps: workflow.steps.filter(node => node.stage !== step.stage) });
              select(null);
            }} />
          </View>
        ) : (
          <Section title="Workflow settings">
            <Field label="Name" value={workflow.name} edit={name => edit({ ...workflow, name })} />
            <View style={styles.stack}>
              <Text style={styles.body}>Available in</Text>
              <View style={styles.row}>
                <Action label="Global" icon="Globe" active={!projectScope}
                  onPress={() => {
                    setProjectScope(false);
                    if (!workflow.projectId) return;
                    const next = { ...workflow };
                    delete next.projectId;
                    edit(next);
                  }} />
                <Action label="Paseo project" icon="FolderGit2" active={projectScope} onPress={() => setProjectScope(true)} />
              </View>
              {projectScope && <>
                {!workflow.projectId && <Text style={styles.muted}>Choose a project to limit where this workflow can run.</Text>}
                <ProjectChoices hostId={hostId} value={workflow.projectId}
                  choose={projectId => edit({ ...workflow, projectId })} />
              </>}
            </View>
            <Toggle label="Workflow enabled" value={workflow.enabled} edit={enabled => edit({ ...workflow, enabled })} />
            <Toggle label="Hide from workflow picker" value={workflow.hidden ?? false}
              edit={hidden => edit({ ...workflow, hidden })} />
            <Text style={styles.muted}>Other workflows can still call this workflow.</Text>
            {(nodes.enabled("mergeRequest") || nodes.enabled("watch")) &&
              <Toggle label={workflow.kind === "gitlab" ? "Update MR description" : workflow.kind === "github" ? "Update PR description" : "Update PR or MR description"}
                value={workflow.updateDescription ?? true} edit={updateDescription => edit({ ...workflow, updateDescription })} />}
            <Field label={workflow.kind === "default" ? "Maximum verification rounds" : "Maximum CI repairs"}
              value={workflow.rounds ? String(workflow.rounds) : ""}
              edit={value => edit({ ...workflow, rounds: Number(value) })} numeric />
            <View style={{ gap: 5, paddingTop: 11, borderTopWidth: 1, borderColor: colors.border }}>
              <Action label="Duplicate workflow" icon="Copy" quiet onPress={copy} />
              {callers.length > 0 && <Text style={styles.muted}>Called by {callers.map(item => item.name).join(", ")}.
                Remove those references first.</Text>}
              <Action label="Remove workflow" icon="Trash2" quiet danger disabled={callers.length > 0} onPress={remove} />
            </View>
          </Section>
        )}
      </View>
    </View>
  );
}

type LibraryKind = "agents" | "skills" | "hooks";
const categories = {
  agents: { title: "Agents", icon: "Bot", add: "Add agent", hint: "Agents carry out steps such as planning, reviewing, and fixing." },
  skills: { title: "Skills", icon: "BookOpen", add: "Add skill", hint: "Skills add reusable instructions to an agent’s prompt." },
  hooks: { title: "Hooks", icon: "Terminal", add: "Add hook", hint: "Hooks run commands before or after selected steps." },
} satisfies Record<LibraryKind, { title: string; icon: string; add: string; hint: string }>;

export function Library({ catalog, edit, cwd, wide }: {
  catalog: Catalog; edit: (next: Catalog) => void; cwd?: string; wide: boolean;
}) {
  const { colors, styles, focus } = useWorkflowTheme();
  const [kind, setKind] = useState<LibraryKind>("agents");
  const [id, select] = useState<string | null>(null);
  const agents = catalog.agents;
  const skills = catalog.skills;
  const hooks = catalog.hooks;
  const selectedAgent = kind === "agents" ? agents.find(agent => agent.id === id) : undefined;
  const selectedSkill = kind === "skills" ? skills.find(skill => skill.id === id) : undefined;
  const selectedHook = kind === "hooks" ? hooks.find(hook => hook.id === id) : undefined;
  const items = catalog[kind];
  const entry = selectedAgent ?? selectedSkill ?? selectedHook;
  const category = categories[kind];
  const usedBy = selectedAgent
    ? catalog.workflows.flatMap(flow => flow.steps.filter(node => node.agentId === id).map(node => `${flow.name} / ${stageLabel(node.stage, flow.kind)}`))
    : selectedSkill ? agents.filter(agent => id !== null && agent.skills.includes(id)).map(agent => agent.name)
      : selectedHook ? catalog.workflows.flatMap(flow => flow.steps
        .filter(node => id !== null && [...node.before, ...node.after].includes(id)).map(node => `${flow.name} / ${stageLabel(node.stage, flow.kind)}`))
        : [];
  const updateAgent = (next: Agent) => edit({ ...catalog, agents: replace(agents, next) });
  const updateSkill = (next: Skill) => edit({ ...catalog, skills: replace(skills, next) });
  const updateHook = (next: Hook) => edit({ ...catalog, hooks: replace(hooks, next) });
  const add = () => {
    const key = makeId(items, kind);
    if (kind === "agents") edit({ ...catalog, agents: [...agents, { id: key, name: "New agent", provider: "codex", mode: "", instructions: "", skills: [] }] });
    if (kind === "skills") edit({ ...catalog, skills: [...skills, { id: key, name: "New skill", instructions: "" }] });
    if (kind === "hooks") edit({ ...catalog, hooks: [...hooks, { id: key, name: "New hook", enabled: false, command: commandDefaults() }] });
    select(key);
  };
  const remove = () => {
    if (usedBy.length) return;
    if (kind === "agents") edit({ ...catalog, agents: agents.filter(item => item.id !== id) });
    if (kind === "skills") edit({ ...catalog, skills: skills.filter(item => item.id !== id) });
    if (kind === "hooks") edit({ ...catalog, hooks: hooks.filter(item => item.id !== id) });
    select(null);
  };

  return (
    <View style={styles.stack}>
      <View accessibilityRole="tablist" accessibilityLabel="Library categories"
        style={[styles.row, { borderBottomWidth: 1, borderColor: colors.border, gap: 12 }]}>
        {(["agents", "skills", "hooks"] as const).map(key => {
          const selected = kind === key;
          const color = selected ? colors.accent : colors.muted;
          return <Pressable key={key} accessibilityRole="tab" aria-selected={selected}
            onPress={() => { if (kind !== key) { setKind(key); select(null); } }}
            style={[styles.row, focus, { paddingHorizontal: 13, paddingVertical: 10, gap: 7,
              borderBottomWidth: 2, borderColor: selected ? colors.accent : "transparent" }]}>
            <Icon name={categories[key].icon} size={16} color={color} />
            <Text style={[styles.body, { color: selected ? colors.accentText : colors.muted, fontWeight: "700" }]}>{categories[key].title}</Text>
          </Pressable>;
        })}
      </View>
      <View style={wide ? styles.split : styles.stack}>
        <View style={[styles.section, wide && { width: 242 }, { gap: 9, padding: 12 }]}>
          <View style={styles.row}><Action label={category.add} icon="Plus" primary onPress={add} /></View>
          {!items.length && <Text style={styles.muted}>No {kind} yet.</Text>}
          {items.map(item => <Pressable key={item.id} accessibilityRole="button" accessibilityState={{ selected: id === item.id }}
            onPress={() => select(item.id)} style={({ pressed }) => [focus, {
              flexDirection: "row", alignItems: "center", gap: 8, minHeight: 39, paddingHorizontal: 9, borderRadius: 7,
              backgroundColor: id === item.id || pressed ? colors.accentSoft : colors.field,
            }]}>
            <Icon name={category.icon} size={15} color={id === item.id ? colors.accent : colors.muted} />
            <Text style={[styles.body, { flex: 1, fontWeight: "600" }]} numberOfLines={1}>{item.name}</Text>
            <Icon name="ChevronRight" size={14} color={colors.muted} />
          </Pressable>)}
        </View>
        <View style={[styles.section, wide && { flex: 1, maxWidth: 720 }]}>
          <Text style={styles.heading}>{entry?.name || `About ${kind}`}</Text>
          {!entry && <Text style={styles.body}>{category.hint}</Text>}
          {selectedAgent && <>
            <Field label="Name" value={selectedAgent.name} hint="Shown when you assign an agent to a step."
              edit={name => updateAgent({ ...selectedAgent, name })} />
            <AgentFields key={selectedAgent.id} value={selectedAgent} cwd={cwd} skills={skills}
              edit={config => updateAgent({ ...selectedAgent, ...config })} />
          </>}
          {selectedSkill && <>
            <Field label="Name" value={selectedSkill.name} edit={name => updateSkill({ ...selectedSkill, name })} />
            <Field label="Skill instructions" value={selectedSkill.instructions} multiline
              hint="Write the rule or checklist an agent should follow when this skill is selected."
              placeholder="Example: Cover failure paths and include a regression test when fixing a bug."
              edit={instructions => updateSkill({ ...selectedSkill, instructions })} />
          </>}
          {selectedHook && <>
            <Field label="Name" value={selectedHook.name} edit={name => updateHook({ ...selectedHook, name })} />
            <Text style={styles.muted}>The command runs in the workflow checkout when a step references this hook.</Text>
            <Toggle label="Hook enabled" value={selectedHook.enabled} edit={enabled => updateHook({ ...selectedHook, enabled })} />
            <CommandFields item={selectedHook.command} edit={command => updateHook({ ...selectedHook, command })} />
          </>}
          {entry && <>
            {usedBy.length > 0 && <Text style={styles.muted}>Used by {usedBy.join(", ")}. Detach these references before removing.</Text>}
            <Action label="Remove from library" disabled={usedBy.length > 0} onPress={remove} />
          </>}
        </View>
      </View>
    </View>
  );
}
