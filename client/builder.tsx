import { useRef, useState } from "react";
import { Pressable, ScrollView, Text, View, useWindowDimensions } from "react-native";
import { useRpc, useSettings } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { GraphCanvas, GraphNodeConnections, graphNodeLabel } from "./graph-canvas";
import { graphNodeId, removeGraphNodes } from "../shared/graph-edit";
import { migrateWorkflowGraph, type GraphNode } from "../shared/graph";
import { stepIcons } from "./canvas";
import {
  agentStages, commandStages, stageLabel, template, workflowAvailable, workflowNodes,
  type WorkflowTemplate, type Agent, type Catalog, type Command, type CustomNode, type Hook, type IfCheck, type Skill, type Stage, type Step, type Workflow, type ProjectConfig,
} from "../shared/builder";
import { executeStep, type RunInput } from "../shared/workflow";
import { Action, Checklist, Choices, Field, Section, Toggle } from "./controls";
import { useWorkflowTheme } from "./theme";
import { ProviderLibrary } from "./provider-library";
import { AgentFields } from "./agent-fields";
import { ProjectChoices } from "./projects";
import { integrationDefaultVisible } from "../shared/integration-defaults";
import { integrationSettings } from "../shared/integrations";
import { useIntegrationCredentials, WorkflowIntegrationWarning } from "./integrations";
import { sortWorkflows } from "./workflow-picker";
import type { WorkspaceTarget } from "./run-setup";

function useIntegrationVisibility() {
  const settings = useSettings(integrationSettings);
  const { credentials } = useIntegrationCredentials();
  return (entry: Agent | Workflow) => integrationDefaultVisible(entry,
    settings.status === "ready" ? settings.values : undefined, credentials);
}

export function makeId(items: { id: string }[], prefix: string) {
  let suffix = 1;
  while (items.some(item => item.id === `${prefix}-${suffix}`)) suffix++;
  return `${prefix}-${suffix}`;
}

export function makeWorkflow(catalog: Catalog, kind: WorkflowTemplate, name: string, source?: Workflow): Workflow {
  const id = makeId(catalog.workflows, "workflow");
  const workflow = source ? { ...source, id, name, hidden: false } : template(kind, id, name);
  const steps = workflow.steps.map(node => node.agentId && !catalog.agents.some(agent => agent.id === node.agentId)
    ? { ...node, agentId: null, enabled: false } : node);
  return source ? { ...workflow, steps } : migrateWorkflowGraph({ ...workflow, steps });
}

function ManagedDeliveryCanvas({ node, kind, selectedStep, selectStep, height }: {
  node: GraphNode; kind: Workflow["kind"]; selectedStep: number; selectStep: (index: number) => void; height: number;
}) {
  const { colors, styles, focus } = useWorkflowTheme();
  const steps = (node.steps ?? []).map((step, index) => ({ step, index }));
  const repair = steps.find(item => item.step.stage === "fix");
  const delivery = steps.filter(item => item.step.stage !== "fix");
  const repairPath = ["commit", "review", "push", "watch"].filter(stage =>
    delivery.some(item => item.step.stage === stage && item.step.enabled))
    .map(stage => stage === "watch" ? "Watch CI" : stage === "review" ? "Review" : stage === "commit" ? "Commit" : "Push");
  const card = ({ step, index }: (typeof steps)[number]) => <Pressable key={index} accessibilityRole="button"
    accessibilityLabel={`Edit ${stageLabel(step.stage, kind)}`} onPress={() => selectStep(index)}
    style={[focus, { width: 132, minHeight: 112, padding: 12, gap: 9, borderRadius: 13, borderWidth: selectedStep === index ? 2 : 1,
      borderColor: selectedStep === index ? colors.accent : colors.border, backgroundColor: colors.panel,
      opacity: step.enabled ? 1 : 0.5 }]}>
    <Icon name={stepIcons[step.stage]} size={23} color={colors.text} />
    <Text style={[styles.body, { fontWeight: "700" }]}>{stageLabel(step.stage, kind)}</Text>
    {!step.enabled && <Text style={styles.caption}>OFF</Text>}
  </Pressable>;
  return <View style={{ height, padding: 22, gap: 22, backgroundColor: colors.canvas }}>
    <View style={{ gap: 4 }}>
      <Text style={styles.heading}>Git delivery</Text>
      <Text style={styles.muted}>Choose a step to edit its agent, hooks, or settings. Delivery keeps the review, push, and CI repair checkpoints together.</Text>
    </View>
    <ScrollView horizontal contentContainerStyle={{ alignItems: "center", gap: 10, paddingBottom: 8 }}>
      {delivery.map((item, index) => <View key={item.index} style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
        {card(item)}
        {index < delivery.length - 1 && <Icon name="ArrowRight" size={17} color={colors.muted} />}
      </View>)}
    </ScrollView>
    {repair && <View style={{ gap: 10, borderWidth: 1, borderColor: colors.border, borderRadius: 12, padding: 12 }}>
      <Text style={styles.caption}>WATCH CI FAILS ↓</Text>
      <ScrollView horizontal contentContainerStyle={{ flexDirection: "row", alignItems: "center", gap: 12, paddingBottom: 4 }}>
        {delivery.some(item => item.step.stage === "review" && item.step.enabled) && <>
          <Text style={styles.body}>Review failure</Text>
          <Icon name="ArrowRight" size={17} color={colors.danger} />
        </>}
        {card(repair)}
        <Icon name="ArrowRight" size={17} color={colors.danger} />
        <Text style={styles.body}>{repairPath.join(" → ")} ↺</Text>
      </ScrollView>
      <Text style={styles.muted}>The same delivery steps run again after a fix, up to the repair limit.</Text>
    </View>}
  </View>;
}

const addOrRemove = (ids: string[], id: string) => ids.includes(id) ? ids.filter(value => value !== id) : [...ids, id];
const commandDefaults = (): Command => ({ executable: "", args: [], timeoutSeconds: 120 });
const replace = <T extends { id: string }>(items: T[], next: T): T[] =>
  items.map(item => item.id === next.id ? next : item);
const upsert = <T extends { id: string }>(items: T[], next: T): T[] =>
  items.some(item => item.id === next.id) ? replace(items, next) : [...items, next];

const stepDescriptions: Record<Stage, string> = {
  fetch: "Fetch an issue, page, or merge request as structured context for all following agents and called workflows. No planning or file edits.",
  plan: "Ask an agent to inspect the checkout and propose an implementation plan and checks.",
  implement: "Ask an agent to implement the task and leave the changes uncommitted.",
  check: "Run the configured commands in the checkout. Failures feed the next fix attempt.",
  review: "Ask an agent to review the changes and return an approval or findings.",
  fix: "Ask an agent to address failed checks or review findings, then verify again.",
  final: "Run a final check after approval. Reuse Run checks commands when this step has none.",
  branch: "Create a feature branch if the selected checkout is on the remote’s default branch.",
  commit: "Create a local commit with an automatically generated message when files have changed.",
  push: "Push the workflow’s commit to the selected Git remote.",
  mergeRequest: "Open or reuse the pull or merge request for this branch. The plugin can refresh its description from pushed changes.",
  watch: "Wait for CI jobs on the pushed commit. Choose specific jobs when you start the run or watch all jobs.",
  call: "Run another workflow in the same checkout after the preceding steps succeed.",
  custom: "Run an existing agent, commands, or both, with optional before and after hooks.",
};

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

function ExecuteIf({ check, workflow, workspace, hostId }: {
  check: IfCheck; workflow: Workflow; workspace?: WorkspaceTarget; hostId: string;
}) {
  const { colors, styles } = useWorkflowTheme();
  const execute = useRpc(executeStep);
  const availableWorkspace = workspace && workflowAvailable(workflow, workspace.projectId) ? workspace : undefined;
  const [kind, chooseKind] = useState<RunInput["target"]["kind"]>(availableWorkspace ? "workspace" : "project");
  const [projectId, chooseProject] = useState("");
  const [directory, setDirectory] = useState("");
  const [show, setShow] = useState(false);
  const [running, setRunning] = useState(false);
  const inFlight = useRef(false);
  const [result, setResult] = useState<{
    key: string; outcome?: { passed: boolean; output: string }; error?: string;
  }>();

  let target: RunInput["target"] | undefined;
  const selectedProject = workflow.projectId ?? projectId;
  if (kind === "workspace" && availableWorkspace) target = { kind, workspaceId: availableWorkspace.id };
  if (kind === "project" && selectedProject) target = { kind, projectId: selectedProject };
  if (kind === "directory" && !workflow.projectId && directory.trim()) target = { kind, path: directory.trim() };
  const request = { workflowId: workflow.id, check, target };
  const key = JSON.stringify(request);
  const visibleResult = result?.key === key ? result : undefined;

  const run = async () => {
    if (inFlight.current) return;
    const input = executeStep.input.safeParse(request);
    if (!input.success) {
      const issue = input.error.issues[0];
      setResult({ key, error: [issue.path.join(" · "), issue.message].filter(Boolean).join(" · ") });
      return;
    }
    inFlight.current = true;
    setRunning(true);
    setResult(undefined);
    try {
      setResult({ key, outcome: await execute(input.data) });
    } catch (problem) {
      setResult({ key, error: problem instanceof Error ? problem.message : String(problem) });
    } finally {
      inFlight.current = false;
      setRunning(false);
    }
  };

  return <View style={styles.stack}>
    {!show ? <Action label="Execute step" icon="Play" onPress={() => setShow(true)} /> : <>
      <Text style={styles.heading}>Execute step</Text>
      <Text style={styles.muted}>Run this check once in a temporary Git worktree from the selected checkout’s current commit.</Text>
      <Text style={styles.muted}>Save a new workflow once before executing an If.</Text>
      <View style={styles.row}>
        {availableWorkspace && <Action label="This workspace" icon="PanelsTopLeft"
          active={kind === "workspace"} onPress={() => chooseKind("workspace")} />}
        <Action label={workflow.projectId ? "Workflow project" : "Paseo project"} icon="FolderGit2"
          active={kind === "project"} onPress={() => chooseKind("project")} />
        {!workflow.projectId && <Action label="Directory" icon="Folder"
          active={kind === "directory"} onPress={() => chooseKind("directory")} />}
      </View>
      {kind === "workspace" && availableWorkspace && <Text style={styles.muted}>{availableWorkspace.name}</Text>}
      {kind === "project" && !workflow.projectId && <ProjectChoices hostId={hostId} value={projectId} choose={chooseProject} />}
      {kind === "directory" && !workflow.projectId && <Field label="Directory path" value={directory} edit={setDirectory}
        hint="Enter an absolute Git checkout path on the Paseo host." placeholder="/path/to/repository" />}
      <View style={styles.row}>
        <Action label={running ? "Executing…" : "Execute step"} icon="Play" primary
          disabled={running || !target || !check.command.executable.trim() || !check.name.trim()}
          onPress={() => void run()} />
        <Action label="Close" quiet disabled={running} onPress={() => setShow(false)} />
      </View>
      {visibleResult?.error && <Text accessibilityLiveRegion="polite" selectable
        style={[styles.body, { color: colors.danger }]}>{visibleResult.error}</Text>}
      {visibleResult?.outcome && <View style={styles.stack}>
        <Text accessibilityLiveRegion="polite" style={[styles.body, { fontWeight: "700" }, !visibleResult.outcome.passed &&
          { color: colors.danger }]}>{visibleResult.outcome.passed ? "True · Check passed" : "False · Check failed"}</Text>
        {visibleResult.outcome.output && <Text selectable style={styles.muted}>{visibleResult.outcome.output}</Text>}
      </View>}
    </>}
  </View>;
}

function IfChecks({ checks, workflow, hooks, workspace, hostId, edit }: {
  checks: IfCheck[]; workflow: Workflow; hooks: Hook[]; workspace?: WorkspaceTarget; hostId: string;
  edit: (checks: IfCheck[]) => void;
}) {
  const { colors, styles } = useWorkflowTheme();
  const [selected, choose] = useState(checks[0]?.id);
  const check = checks.find(item => item.id === selected);
  const update = (next: IfCheck) => edit(replace(checks, next));
  const add = () => {
    const id = makeId(checks, "if");
    edit([...checks, {
      id, name: "If command passes", enabled: true, allowFailure: false,
      before: [], after: [], command: commandDefaults(),
    }]);
    choose(id);
  };

  return <View style={[styles.stack, { borderTopWidth: 1, borderColor: colors.border, paddingTop: 12 }]}>
    <View style={[styles.row, { justifyContent: "space-between" }]}>
      <Text style={styles.heading}>If</Text>
      <Action label="Add If" icon="Plus" quiet onPress={add} />
    </View>
    <Text style={styles.muted}>Check command results after Implement finishes.</Text>
    {!!checks.length && <View style={styles.stack}>
      <Choices items={checks.map(item => ({ id: item.id, name: `${item.name || "Untitled If"}${item.enabled ? "" : " (off)"}` }))}
        selected={check ? [check.id] : []} change={choose} empty="" />
      {check && <View style={[styles.stack, { backgroundColor: colors.field, borderRadius: 8, padding: 10 }]}>
        <Field label="Name" value={check.name} edit={name => update({ ...check, name })} />
        <Toggle label="If enabled" value={check.enabled} edit={enabled => update({ ...check, enabled })} />
        <CommandFields item={check.command} edit={command => update({ ...check, command })} />
        <Toggle label="Allow failure" value={check.allowFailure} edit={allowFailure => update({ ...check, allowFailure })} />
        <Text style={styles.muted}>True (exit code 0) · Continue.</Text>
        <Text style={styles.muted}>{check.allowFailure
          ? "False · Record a warning and continue."
          : "False · Send the failure to the same Implement agent, then check again."}</Text>
        <Field label="Instructions and tips (optional)" value={check.instructions ?? ""}
          hint="Send these tips with the command output when the agent needs to fix a failure." multiline
          edit={instructions => update({ ...check, instructions })} />
        {!!hooks.length && <>
          <Text style={styles.caption}>BEFORE IF</Text>
          <Checklist items={hooks} selected={check.before}
            change={id => update({ ...check, before: addOrRemove(check.before, id) })} />
          <Text style={styles.caption}>AFTER IF</Text>
          <Checklist items={hooks} selected={check.after}
            change={id => update({ ...check, after: addOrRemove(check.after, id) })} />
        </>}
        <ExecuteIf key={check.id} check={check} workflow={workflow} workspace={workspace} hostId={hostId} />
        <Action label="Remove If" icon="Trash2" quiet danger onPress={() => {
          const next = checks.filter(item => item.id !== check.id);
          edit(next);
          choose(next[0]?.id);
        }} />
      </View>}
    </View>}
  </View>;
}

function StepHooks({ step, hooks, edit }: { step: Step; hooks: Hook[]; edit: (next: Step) => void }) {
  const { colors, styles } = useWorkflowTheme();
  const [open, setOpen] = useState(false);
  const assigned = step.before.length + step.after.length;
  if (!hooks.length && !assigned) return null;
  return <View style={{ gap: 8, borderTopWidth: 1, borderColor: colors.border, paddingTop: 12 }}>
    <View style={[styles.row, { justifyContent: "space-between" }]}>
      {assigned > 0 && <Text style={styles.muted}>{assigned} attached {assigned === 1 ? "command" : "commands"}</Text>}
      <Action label={open ? "Hide step commands" : "Optional step commands"} icon={open ? "ChevronUp" : "ChevronDown"}
        quiet onPress={() => setOpen(value => !value)} />
    </View>
    {open && <View style={styles.stack}>
      <Text style={styles.muted}>Optional shell commands in the workflow checkout. Before runs ahead of this step; after runs following its action. Create reusable commands under Library → Hooks.</Text>
      {hooks.length ? <>
        <Text style={styles.caption}>RUN BEFORE THIS STEP</Text>
        <Checklist items={hooks} selected={step.before}
          change={id => edit({ ...step, before: addOrRemove(step.before, id) })} />
        <Text style={styles.caption}>RUN AFTER THIS STEP</Text>
        <Checklist items={hooks} selected={step.after}
          change={id => edit({ ...step, after: addOrRemove(step.after, id) })} />
      </> : <Text style={styles.muted}>No command hooks in the library yet.</Text>}
    </View>}
  </View>;
}

export function FlowEditor({ workflow: savedWorkflow, catalog, edit, remove, copy, hostId, workspace, lockScope }: {
  workflow: Workflow; catalog: Catalog; edit: (next: Workflow) => void; remove?: () => void; copy?: () => void;
  activeStep?: string; wide: boolean; hostId: string; workspace?: WorkspaceTarget; lockScope?: boolean;
}) {
  // Display saved workflows as graphs without writing until the user edits.
  const migrated = migrateWorkflowGraph(savedWorkflow);
  const workflow = { ...migrated, graph: migrated.graph! };
  const { colors, styles, focus } = useWorkflowTheme();
  const { height } = useWindowDimensions();
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [nodeQuery, setNodeQuery] = useState("");
  const [selected, select] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [addingAtStart, setAddingAtStart] = useState(false);
  const [deliveryStep, setDeliveryStep] = useState(0);
  const [projectScope, setProjectScope] = useState(Boolean(workflow.projectId));
  const nodes = workflowNodes(workflow);
  const managedDelivery = workflow.graph.nodes.length === 1 && workflow.graph.nodes[0].kind === "legacy-delivery";
  const graphNode = workflow.graph.nodes.find(node => node.id === selected);
  const deliveryIndex = graphNode?.steps?.[deliveryStep] ? deliveryStep : 0;
  const step = graphNode?.kind === "legacy-delivery" ? graphNode.steps?.[deliveryIndex] : graphNode?.step;
  const callers = catalog.workflows.filter(item => workflowNodes(item).ordered.some(call => call.stage === "call"
    && (call.targetWorkflowId === workflow.id || Object.values(call.routes ?? {}).includes(workflow.id))));
  const integrationVisible = useIntegrationVisibility();
  const visibleAgents = catalog.agents.filter(agent => !agent.hidden);
  const selectedAgent = catalog.agents.find(agent => agent.id === step?.agentId);
  const callTarget = catalog.workflows.find(item => item.id === (step?.stage === "call" ? step.targetWorkflowId : nodes.get("call")?.targetWorkflowId));
  const openNode = (id: string | null) => { select(id); setInspectorOpen(Boolean(id)); setAdding(false); };
  const nodeOptions = ([...new Set([...template(workflow.kind, workflow.id, workflow.name).steps.map(node => node.stage), "fetch", "call"])] as Stage[])
    .map(stage => ({ id: stage, name: stageLabel(stage, workflow.kind), icon: stepIcons[stage], description: stepDescriptions[stage], add: () => addStep(stage) }));
  const customOptions = catalog.customNodes.map(item => ({ id: `custom-${item.id}`, name: item.name,
    icon: stepIcons.custom, description: item.description || "Reusable node from Library → Nodes", add: () => addStep("custom", item.name, item) }));
  const controlOptions = [
    { id: "custom-node", name: "New custom node", icon: stepIcons.custom,
      description: "Configure an agent, commands, or both on this node.", add: () => addStep("custom", "Custom node") },
    { id: "condition", name: "Condition", icon: "GitFork", description: "Choose a path based on command results.", add: () => addControl("condition") },
    { id: "retry", name: "Retry", icon: "RotateCcw", description: "Repeat a path with an attempt limit.", add: () => addControl("retry") },
  ];
  const matches = [...nodeOptions, ...customOptions, ...controlOptions].filter(item => `${item.name} ${item.description}`.toLowerCase().includes(nodeQuery.toLowerCase()));
  const updateStep = (next: Step) => edit({ ...workflow, graph: { ...workflow.graph,
    nodes: workflow.graph.nodes.map(node => node.id === selected ? node.kind === "legacy-delivery"
      ? { ...node, steps: node.steps!.map((step, index) => index === deliveryIndex ? next : step) } : { ...node, step: next } : node) } });
  const addStep = (stage: Stage, name?: string, custom?: CustomNode) => {
    const preset = custom ? structuredClone(custom.step) : stage === "fetch"
      ? { stage, enabled: true, agentId: null, before: [], after: [], commands: [] }
      : stage === "call"
      ? { stage, enabled: true, agentId: null, targetWorkflowId: null, before: [], after: [], commands: [] }
      : template(workflow.kind, workflow.id, workflow.name).steps.find(node => node.stage === stage)
        ?? { stage, enabled: true, agentId: null, before: [], after: [], commands: [] };
    const proposed = { ...preset, agentId: catalog.agents.find(agent => agent.id === preset.agentId)?.id ?? null };
    if (workflow.graph.nodes.length >= 100) return;
    {
      const graph = workflow.graph;
      const id = graphNodeId(graph.nodes);
      const previous = addingAtStart ? undefined
        : graph.nodes.find(node => node.id === selected) ?? graph.nodes.find(node => !node.next && !node.failure && node.kind === "step");
      const node: GraphNode = { id, name, kind: "step", ...(custom ? { customNodeId: custom.id } : {}),
        step: { ...proposed, enabled: stage === "custom" ? Boolean(proposed.enabled && (proposed.agentId || proposed.commands.length)) : true },
        next: addingAtStart ? graph.entry : previous?.next ?? null };
      edit({ ...workflow, graph: { entry: addingAtStart ? id : graph.entry ?? id,
        nodes: [...graph.nodes.map(item => item.id === previous?.id ? { ...item, next: id } : item), node] } });
      select(id); setInspectorOpen(true);
    }
    setAdding(false); setAddingAtStart(false);
  };
  const addControl = (kind: "condition" | "retry") => {
    if (workflow.graph.nodes.length >= 100) return;
    const graph = workflow.graph; const id = graphNodeId(graph.nodes);
    const previous = addingAtStart ? undefined
      : graph.nodes.find(node => node.id === selected) ?? graph.nodes.findLast(node => !node.next && !node.failure && node.kind === "step");
    const node: GraphNode = { id, kind, step: { stage: "check", enabled: true, agentId: null, before: [], after: [], commands: [] },
      next: addingAtStart ? graph.entry : previous?.next ?? null, ...(kind === "retry" ? { maxVisits: 3 } : {}) };
    edit({ ...workflow, graph: { entry: addingAtStart ? id : graph.entry ?? id,
      nodes: [...graph.nodes.map(item => item.id === previous?.id ? { ...item, next: id } : item), node] } });
    select(id); setInspectorOpen(true); setAdding(false); setAddingAtStart(false);
  };
  return (
    <View style={{ position: "relative", minWidth: 0 }}>
      <View style={{ borderRadius: 14, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.panel, overflow: "hidden" }}>
        <View style={[styles.row, { paddingHorizontal: 14, paddingVertical: 10, justifyContent: "space-between",
          borderBottomWidth: 1, borderColor: colors.border }]}>
          <View style={[styles.row, { flexShrink: 1 }]}>
            <Icon name="Workflow" size={16} color={colors.accent} />
            <Text style={[styles.heading, { flexShrink: 1 }]} numberOfLines={1}>{workflow.name}</Text>
            {!workflow.enabled && <Text style={styles.caption}>Off</Text>}
          </View>
          <View style={styles.row}>
            <Action label="Settings" icon="Settings2" quiet active={inspectorOpen && !selected}
              onPress={() => { select(null); setInspectorOpen(value => selected ? true : !value); setAdding(false); }} />
            <Action label="Add node" icon="Plus" active={adding} disabled={workflow.graph.nodes.length >= 100}
              onPress={() => { setAdding(value => !value); setNodeQuery(""); setInspectorOpen(false); }} />
          </View>
        </View>
        {adding && <View style={{ position: "absolute", top: 58, right: 12, width: 290, maxWidth: "94%", zIndex: 30,
          borderRadius: 12, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.panel,
          boxShadow: "0 8px 28px rgba(0,0,0,0.12)", padding: 12, gap: 10 }}>
          <View style={[styles.row, { justifyContent: "space-between" }]}>
            <Text style={styles.heading}>Add a node</Text>
            <Action label="Close" icon="X" quiet onPress={() => setAdding(false)} />
          </View>
          <Field label="Search nodes" value={nodeQuery} edit={setNodeQuery} placeholder="Search for an action…" />
          <ScrollView style={{ maxHeight: 280 }} keyboardShouldPersistTaps="handled">
            {matches.map(item => <Pressable key={item.id} accessibilityRole="button" accessibilityLabel={`Add ${item.name}`} onPress={item.add}
              style={({ pressed }) => [focus, { flexDirection: "row", gap: 12, padding: 11, borderRadius: 8, backgroundColor: pressed ? colors.field : "transparent" }]}>
              <View style={{ width: 32, height: 32, borderRadius: 8, backgroundColor: colors.field, alignItems: "center", justifyContent: "center" }}>
                <Icon name={item.icon} size={17} color={colors.text} />
              </View>
              <View style={{ flex: 1, gap: 2 }}><Text style={[styles.body, { fontWeight: "600" }]}>{item.name}</Text>
                <Text numberOfLines={2} style={styles.muted}>{item.description}</Text></View>
            </Pressable>)}
            {!matches.length && <Text style={[styles.muted, { padding: 12 }]}>No matching actions.</Text>}
          </ScrollView>
        </View>}
        {managedDelivery
          ? <ManagedDeliveryCanvas node={workflow.graph.nodes[0]} kind={workflow.kind}
              selectedStep={inspectorOpen && selected === workflow.graph.nodes[0].id ? deliveryIndex : -1}
              selectStep={index => { setDeliveryStep(index); openNode(workflow.graph.nodes[0].id); }}
              height={Math.max(340, Math.min(560, height - 400))} />
          : <GraphCanvas key={workflow.id} graph={workflow.graph} kind={workflow.kind} agents={catalog.agents} workflows={catalog.workflows}
              canvasHeight={Math.max(340, Math.min(560, height - 400))}
              onAddNode={(after, atStart) => { select(after ?? null); setAddingAtStart(Boolean(atStart)); setAdding(true); setNodeQuery(""); setInspectorOpen(false); }}
              selected={selected} select={openNode} change={graph => edit({ ...workflow, graph })} />}
      </View>
      {inspectorOpen && <View style={{ position: "absolute", top: 62, right: 12, width: 330, maxWidth: "94%", zIndex: 20,
        borderRadius: 12, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.panel, overflow: "hidden",
        boxShadow: "0 8px 28px rgba(0,0,0,0.12)" }}>
        <View style={[styles.row, { padding: 12, borderBottomWidth: 1, borderColor: colors.border, justifyContent: "space-between", flexWrap: "nowrap" }]}>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={styles.caption}>{step ? managedDelivery ? "DELIVERY STEP" : "NODE" : "WORKFLOW"}</Text>
            <Text numberOfLines={1} style={styles.heading}>{managedDelivery && step ? stageLabel(step.stage, workflow.kind)
              : graphNode ? graphNodeLabel(graphNode, workflow.kind) : "Settings"}</Text>
          </View>
          <Action label="Close" icon="X" quiet onPress={() => setInspectorOpen(false)} />
        </View>
        <ScrollView nestedScrollEnabled style={{ maxHeight: Math.min(400, Math.max(260, height - 430)) }} keyboardShouldPersistTaps="handled">
        {step ? (
          <View style={styles.section}>
            {graphNode && workflow.graph && !managedDelivery && <GraphNodeConnections node={graphNode} graph={workflow.graph} kind={workflow.kind}
              change={graph => edit({ ...workflow, graph })} />}
            {graphNode?.kind === "legacy-delivery" && !managedDelivery && <View style={styles.stack}>
              <Text style={styles.caption}>DELIVERY STEP SETTINGS</Text>
              <View style={styles.row}>{(graphNode.steps ?? []).map((item, index) => <Action key={`${item.stage}-${index}`} label={stageLabel(item.stage, workflow.kind)} active={deliveryIndex === index}
                onPress={() => setDeliveryStep(index)} />)}</View>
              <Text style={styles.muted}>These internal delivery steps keep their original order and repair rules.</Text>
            </View>}
            {(!graphNode || ["step", "condition", "legacy-delivery"].includes(graphNode.kind)) && <>
            <View style={{ gap: 6 }}>
              <Text style={styles.caption}>STEP SETTINGS</Text>
              <View style={styles.row}>
                <Icon name={stepIcons[step.stage]} color={colors.accent} size={17} />
                <Text style={[styles.heading, { flexShrink: 1 }]}>{stageLabel(step.stage, workflow.kind)}</Text>
              </View>
            </View>
            <Text style={styles.muted}>{graphNode?.kind === "condition" ? "Run commands and follow On pass when all succeed, or On failure otherwise."
              : workflow.graph && graphNode?.kind === "step" && step.stage === "fix" ? "Ask an agent to address the earlier node’s findings. Connect this node wherever corrections are needed."
              : workflow.kind !== "default" && step.stage === "fix"
              ? "Ask an agent to fix failed CI jobs, then commit, push, and check the next run."
              : workflow.kind !== "default" && step.stage === "review"
                ? "Ask an agent to review before each push and gather findings before a CI repair."
                : stepDescriptions[step.stage]}</Text>
            {!workflow.graph && step.stage === "fix" && workflow.kind === "default" && !["check", "review", "final"].some(stage => nodes.enabled(stage as Stage)) && <Text style={[styles.body, { color: colors.danger }]}>Fix findings runs only after a check or review fails. Add and enable a check or review to connect this retry path.</Text>}
            <Toggle label="Step enabled" value={step.enabled} edit={enabled => updateStep({ ...step, enabled })} />
            {graphNode?.kind === "step" && step.stage === "custom" && <>
              <Field label="Node name" value={graphNode.name ?? ""} edit={name => edit({ ...workflow, graph: { ...workflow.graph,
                nodes: workflow.graph.nodes.map(node => node.id === graphNode.id ? { ...node, name } : node) } })} />
              {graphNode.customNodeId && <Text style={styles.muted}>Added from Library → Nodes. Changes to this copy stay in this workflow.</Text>}
            </>}
            {step.stage === "call" && <>
              <Text style={styles.muted}>{workflow.graph ? "Run this workflow here, then continue to the next node." : "Workflow to call after this one succeeds"}</Text>
              {callTarget && callTarget.kind !== "default" && !nodes.enabled("push") &&
                <Text style={styles.muted}>Enable Push here if this is the first workflow in the run.</Text>}
              <Choices items={sortWorkflows(catalog.workflows.filter(item => item.id !== workflow.id && workflowAvailable(item, workflow.projectId)
                && (integrationVisible(item) || item.id === step.targetWorkflowId))).map(item => ({
                id: item.id, name: item.enabled ? item.name : `${item.name} (off)`,
              }))} selected={step.targetWorkflowId ? [step.targetWorkflowId] : []}
                empty="Create another workflow to use this step."
                change={targetWorkflowId => updateStep({ ...step, targetWorkflowId })} />
              {step.targetWorkflowId && !step.enabled && <Action label="Clear workflow"
                onPress={() => updateStep({ ...step, targetWorkflowId: null })} />}
              <Text style={styles.heading}>Switch by remote provider</Text>
              <Text style={styles.muted}>Choose a workflow for GitHub or GitLab remotes. Fallback runs when no provider case matches.</Text>
              {(["github", "gitlab", "fallback"] as const).map(route => <View key={route} style={styles.stack}>
                <Text style={styles.caption}>{route === "fallback" ? "FALLBACK" : route.toUpperCase()}</Text>
                {step.routes?.[route] && (() => {
                  const target = catalog.workflows.find(item => item.id === step.routes?.[route]);
                  return target && target.kind !== "default" ? <WorkflowIntegrationWarning kinds={[target.kind]} /> : null;
                })()}
                <Choices items={sortWorkflows(catalog.workflows.filter(item => item.id !== workflow.id && workflowAvailable(item, workflow.projectId)
                  && (integrationVisible(item) || item.id === step.routes?.[route])))
                  .map(item => ({ id: item.id, name: item.enabled ? item.name : `${item.name} (off)` }))}
                  selected={step.routes?.[route] ? [step.routes[route]!] : []}
                  empty="Create another workflow to use this route."
                  change={targetWorkflowId => updateStep({ ...step, routes: { ...step.routes, [route]: targetWorkflowId } })} />
                {step.routes?.[route] && <Action label="Clear route" quiet onPress={() => {
                  const routes = { ...step.routes };
                  delete routes[route];
                  updateStep({ ...step, routes });
                }} />}
              </View>)}
            </>}
            {agentStages.has(step.stage) && <>
              <Field label="Node instructions" value={step.instructions ?? ""} edit={instructions => updateStep({ ...step, instructions })}
                multiline hint="Applies only to this node. Shared agent instructions and skills still apply."
                placeholder="Describe what this node should do and how to check the result." />
              <Text style={styles.muted}>{step.stage === "custom" ? "Agent (optional when commands are configured)" : "Agent"}</Text>
              <Choices items={visibleAgents.some(agent => agent.id === step.agentId) ? visibleAgents
                : [...visibleAgents, ...catalog.agents.filter(agent => agent.id === step.agentId)]} selected={step.agentId ? [step.agentId] : []}
                empty="Add an agent in Library." change={agentId => updateStep({ ...step, agentId,
                  enabled: step.stage === "custom" ? true : step.enabled })} />
              {step.agentId && (!step.enabled || (step.stage === "custom" && step.commands.length > 0)) &&
                <Action label="Detach agent" onPress={() => updateStep({ ...step, agentId: null })} />}
              {selectedAgent && <View style={{ gap: 6, padding: 10, borderRadius: 8,
                borderWidth: 1, borderColor: colors.border, backgroundColor: colors.background }}>
                <Text style={styles.caption}>AGENT INSTRUCTIONS · {selectedAgent.name}</Text>
                <Text selectable style={styles.body}>{selectedAgent.instructions || "No extra agent instructions configured."}</Text>
                <Text style={styles.muted}>Edit shared instructions and assigned skills under Library → Agents → {selectedAgent.name}. Create and edit skills under Library → Skills.</Text>
                {selectedAgent.skills.map(id => {
                  const skill = catalog.skills.find(item => item.id === id);
                  return skill ? <View key={id} style={{ gap: 4 }}>
                    <Text style={styles.caption}>SKILL · {skill.name}</Text>
                    <Text selectable style={styles.body}>{skill.instructions}</Text>
                  </View> : null;
                })}
                {step.stage === "fetch" && <Text style={styles.muted}>The issue key, project, or search query comes from the run’s inputs or task. This agent only fetches context; planning happens in Plan or the called Default workflow.</Text>}
              </View>}
            </>}
            {step.stage === "implement" && <IfChecks checks={step.ifChecks ?? []} workflow={workflow}
              hooks={catalog.hooks} workspace={workspace} hostId={hostId} edit={ifChecks => updateStep({ ...step, ifChecks })} />}
            {commandStages.has(step.stage) && <>
              <Text style={styles.muted}>Run these commands in the workflow checkout. Exit code 0 passes; a failure follows this node’s On failure connection, if connected.</Text>
              {step.commands.map((item, index) => (
                <View key={index} style={styles.section}>
                  <CommandFields item={item} edit={next => updateStep({
                    ...step, commands: step.commands.map((command, at) => at === index ? next : command),
                  })} />
                  <Action label="Remove check command" onPress={() => updateStep({
                    ...step, commands: step.commands.filter((_, at) => at !== index),
                  })} />
                </View>
              ))}
              <Action label="Add check command" onPress={() => updateStep({ ...step, commands: [...step.commands, commandDefaults()] })} />
            </>}
            {step.stage === "custom" && <>
              <Text style={styles.muted}>Commands run after the agent, if one is selected. A nonzero exit follows On failure.</Text>
              {step.commands.map((item, index) => <View key={index} style={styles.section}>
                <CommandFields item={item} edit={command => updateStep({ ...step,
                  commands: step.commands.map((old, at) => at === index ? command : old) })} />
                <Action label="Remove command" quiet onPress={() => updateStep({ ...step,
                  commands: step.commands.filter((_, at) => at !== index) })} />
              </View>)}
              <Action label="Add command" icon="Plus" onPress={() => updateStep({ ...step,
                enabled: true, commands: [...step.commands, commandDefaults()] })} />
            </>}
            <StepHooks key={`${graphNode?.id ?? step.stage}-${deliveryIndex}`} step={step} hooks={catalog.hooks} edit={updateStep} />
            </>}
            {!managedDelivery && <Action label="Remove node" icon="Trash2" quiet danger onPress={() => {
              edit(workflow.graph && selected ? { ...workflow, graph: removeGraphNodes(workflow.graph, [selected]) }
                : { ...workflow, steps: workflow.steps.filter(node => node.stage !== step.stage) });
              select(null);
            }} />}
          </View>
        ) : (
          <Section title="Workflow settings">
            {workflow.kind !== "default" && <WorkflowIntegrationWarning kinds={[workflow.kind]} />}
            <Field label="Name" value={workflow.name} edit={name => edit({ ...workflow, name })} />
            <View style={styles.stack}>
              <Text style={styles.heading}>Run inputs</Text>
              <Text style={styles.muted}>Ask for values when this workflow starts, such as a Jira issue key or MR number. Every agent receives their labels and values.</Text>
              {(workflow.inputs ?? []).map(field => {
                const update = (patch: Partial<typeof field>) => edit({ ...workflow,
                  inputs: workflow.inputs!.map(item => item.id === field.id ? { ...item, ...patch } : item) });
                return <View key={field.id} style={{ gap: 10, padding: 10, borderWidth: 1, borderColor: colors.border, borderRadius: 8 }}>
                  <Field label="Input label" value={field.name} edit={name => update({ name })} placeholder="Jira issue key" />
                  <Field label="Input instructions" value={field.description ?? ""} edit={description => update({ description })}
                    placeholder="Issue to fetch, for example PROJ-123" />
                  <Toggle label="Required" value={field.required} edit={required => update({ required })} />
                  <Field label="Default value (optional)" value={field.defaultValue ?? ""} edit={defaultValue => update({ defaultValue })} />
                  <Action label="Remove input" quiet danger icon="Trash2" onPress={() => edit({ ...workflow,
                    inputs: workflow.inputs!.filter(item => item.id !== field.id) })} />
                </View>;
              })}
              <Action label="Add input" icon="Plus" disabled={(workflow.inputs?.length ?? 0) >= 20}
                onPress={() => edit({ ...workflow, inputs: [...(workflow.inputs ?? []), {
                  id: makeId(workflow.inputs ?? [], "input"), name: "New input", required: true,
                }] })} />
            </View>
            {!lockScope && <View style={styles.stack}>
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
            </View>}
            <Toggle label="Workflow enabled" value={workflow.enabled} edit={enabled => edit({ ...workflow, enabled })} />
            {workflow.kind === "default" && <Toggle label="Automatically use Git Repair"
              value={workflow.autoRoute ?? false}
              edit={autoRoute => edit({ ...workflow, autoRoute })} />}
            {workflow.kind === "default" && <Text style={styles.muted}>After local work, use Git Repair when Push is enabled and the Git remote’s integration is enabled and signed in. Git Repair selects GitHub or GitLab from the remote. Otherwise, skip remote delivery and stay local. This does not choose an AI provider or MCP server.</Text>}
            <Toggle label="Hide from workflow picker" value={workflow.hidden ?? false}
              edit={hidden => edit({ ...workflow, hidden })} />
            <Text style={styles.muted}>Other workflows can still call this workflow.</Text>
            {(nodes.enabled("mergeRequest") || nodes.enabled("watch")) &&
              <Toggle label={workflow.kind === "gitlab" ? "Update MR description" : workflow.kind === "github" ? "Update PR description" : "Update PR or MR description"}
                value={workflow.updateDescription ?? true} edit={updateDescription => edit({ ...workflow, updateDescription })} />}
            {nodes.enabled("push") && <Toggle label="Require approval before push"
              value={workflow.requirePushApproval ?? false}
              edit={requirePushApproval => edit({ ...workflow, requirePushApproval })} />}
            {(!workflow.graph || workflow.graph.nodes.some(node => node.kind === "legacy-delivery" && node.steps?.some(step => step.stage === "fix" && step.enabled))) &&
              <Field label={workflow.graph || workflow.kind !== "default" ? "Maximum CI repairs" : "Maximum verification rounds"}
                value={workflow.rounds ? String(workflow.rounds) : ""}
                edit={value => edit({ ...workflow, rounds: Number(value) })} numeric />}
            {(copy || remove) && <View style={{ gap: 5, paddingTop: 11, borderTopWidth: 1, borderColor: colors.border }}>
              {copy && <Action label="Duplicate workflow" icon="Copy" quiet onPress={copy} />}
              {remove && callers.length > 0 && <Text style={styles.muted}>Called by {callers.map(item => item.name).join(", ")}.
                Remove those references first.</Text>}
              {remove && <Action label="Remove workflow" icon="Trash2" quiet danger disabled={callers.length > 0} onPress={remove} />}
            </View>}
          </Section>
        )}
        </ScrollView>
      </View>}
    </View>
  );
}

type LibraryKind = "agents" | "skills" | "hooks" | "nodes";
const categories = {
  agents: { title: "Agents", icon: "Bot", add: "Add agent", hint: "Agents carry out steps such as planning, reviewing, and fixing." },
  skills: { title: "Skills", icon: "BookOpen", add: "Add skill", hint: "Skills add reusable instructions to an agent’s prompt." },
  hooks: { title: "Hooks", icon: "Terminal", add: "Add hook", hint: "Hooks run commands before or after selected steps." },
  nodes: { title: "Nodes", icon: "Blocks", add: "Add node", hint: "Build a reusable node with an agent, commands, or both. Adding it to a workflow creates an editable copy." },
} satisfies Record<LibraryKind, { title: string; icon: string; add: string; hint: string }>;

export function Library({ catalog, edit, cwd, wide, project }: {
  catalog: Catalog; edit: (next: Catalog) => void; cwd?: string; wide: boolean;
  project?: { config: ProjectConfig; save: (next: ProjectConfig) => void };
}) {
  const { colors, styles, focus } = useWorkflowTheme();
  const [source, setSource] = useState<"workflow" | "provider">("workflow");
  const [kind, setKind] = useState<LibraryKind>("agents");
  const [id, select] = useState<string | null>(null);
  const agents = catalog.agents;
  const skills = catalog.skills;
  const hooks = catalog.hooks;
  const customNodes = catalog.customNodes;
  const selectedAgent = kind === "agents" ? agents.find(agent => agent.id === id) : undefined;
  const selectedSkill = kind === "skills" ? skills.find(skill => skill.id === id) : undefined;
  const selectedHook = kind === "hooks" ? hooks.find(hook => hook.id === id) : undefined;
  const selectedNode = kind === "nodes" ? customNodes.find(node => node.id === id) : undefined;
  const visibleAgents = agents.filter(agent => !agent.hidden);
  const items = kind === "agents" ? project ? agents : visibleAgents : kind === "nodes" ? customNodes : catalog[kind];
  const entry = selectedAgent ?? selectedSkill ?? selectedHook ?? selectedNode;
  const category = categories[kind];
  const configuredSteps = (flow: Workflow) => flow.graph ? flow.graph.nodes.flatMap(node => node.kind === "legacy-delivery" ? node.steps ?? [] : [node.step]) : flow.steps;
  const usedBy = selectedAgent
    ? [...catalog.workflows.flatMap(flow => workflowNodes(flow).ordered.filter(node => node.agentId === id).map(node => `${flow.name} / ${stageLabel(node.stage, flow.kind)}`)),
      ...customNodes.filter(node => node.step.agentId === id).map(node => `Node ${node.name}`),
      ...catalog.projectConfigs.filter(config => config.agents.some(agent => agent.id === id)).map(config => `Project ${config.projectId}`)]
    : selectedSkill ? [...agents.filter(agent => id !== null && agent.skills.includes(id)).map(agent => agent.name),
      ...catalog.projectConfigs.filter(config => config.agents.some(agent => agent.skills.includes(id ?? ""))).map(config => `Project ${config.projectId}`)]
      : selectedHook ? [...catalog.workflows.flatMap(flow => configuredSteps(flow)
        .filter(node => id !== null && ([...node.before, ...node.after].includes(id) ||
          node.ifChecks?.some(check => [...check.before, ...check.after].includes(id))))
        .map(node => `${flow.name} / ${stageLabel(node.stage, flow.kind)}`)),
        ...customNodes.filter(node => [...node.step.before, ...node.step.after].includes(id ?? "")).map(node => `Node ${node.name}`)]
        : [];
  const updateAgent = (next: Agent) => project ? project.save({ ...project.config,
    agents: upsert(project.config.agents, next) }) : edit({ ...catalog, agents: replace(agents, next) });
  const updateSkill = (next: Skill) => project ? project.save({ ...project.config,
    skills: upsert(project.config.skills, next) }) : edit({ ...catalog, skills: replace(skills, next) });
  const updateHook = (next: Hook) => project ? project.save({ ...project.config,
    hooks: upsert(project.config.hooks, next) }) : edit({ ...catalog, hooks: replace(hooks, next) });
  const updateNode = (next: CustomNode) => project ? project.save({ ...project.config,
    customNodes: upsert(project.config.customNodes, next) }) : edit({ ...catalog, customNodes: replace(customNodes, next) });
  const add = () => {
    const key = makeId(kind === "nodes" ? customNodes : catalog[kind], kind);
    if (kind === "agents") edit({ ...catalog, agents: [...agents, { id: key, name: "New agent", provider: "codex", mode: "", instructions: "", skills: [] }] });
    if (kind === "skills") edit({ ...catalog, skills: [...skills, { id: key, name: "New skill", instructions: "" }] });
    if (kind === "hooks") edit({ ...catalog, hooks: [...hooks, { id: key, name: "New hook", enabled: false, command: commandDefaults() }] });
    if (kind === "nodes") edit({ ...catalog, customNodes: [...customNodes, { id: key, name: "New node", description: "",
      step: { stage: "custom", enabled: false, agentId: null, before: [], after: [], commands: [] } }] });
    select(key);
  };
  const remove = () => {
    if (usedBy.length) return;
    if (kind === "agents") edit({ ...catalog, agents: agents.filter(item => item.id !== id) });
    if (kind === "skills") edit({ ...catalog, skills: skills.filter(item => item.id !== id) });
    if (kind === "hooks") edit({ ...catalog, hooks: hooks.filter(item => item.id !== id) });
    if (kind === "nodes") edit({ ...catalog, customNodes: customNodes.filter(item => item.id !== id) });
    select(null);
  };

  return (
    <View style={styles.stack}>
      <View accessibilityRole="tablist" accessibilityLabel="Library categories"
        style={[styles.row, { borderBottomWidth: 1, borderColor: colors.border, gap: 12 }]}>
        {(["agents", "skills", "hooks", ...(source === "workflow" ? ["nodes" as const] : [])] as const).map(key => {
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
      {!project && <View style={styles.row}>
        <Action label="Workflow library" active={source === "workflow"} onPress={() => setSource("workflow")} />
        <Action label="From providers" active={source === "provider"} onPress={() => { if (kind === "nodes") setKind("agents"); setSource("provider"); }} />
      </View>}
      {source === "provider" && !project ? <ProviderLibrary kind={kind === "nodes" ? "agents" : kind} cwd={cwd} /> : <>
      <Text style={styles.muted}>{project ? "Choose an item to customize it for this project. Other projects keep the shared version. Reusable node changes apply when you add that node later; edit existing node copies under Workflows." : "Create workflow agents, skills, hooks, and reusable nodes here. A node can use an existing agent and its skills, commands, or both. Adding a library node to a workflow creates an editable copy."}</Text>
      <View style={wide ? styles.split : styles.stack}>
        <View style={[styles.section, wide && { width: 242 }, { gap: 9, padding: 12 }]}>
          {!project && <View style={styles.row}><Action label={category.add} icon="Plus" primary onPress={add} /></View>}
          {!items.length && <Text style={styles.muted}>No {kind} yet.</Text>}
          {items.map(item => <Pressable key={item.id} accessibilityRole="button" accessibilityState={{ selected: id === item.id }}
            onPress={() => select(item.id)} style={({ pressed }) => [focus, {
              flexDirection: "row", alignItems: "center", gap: 8, minHeight: 39, paddingHorizontal: 9, borderRadius: 7,
              backgroundColor: id === item.id || pressed ? colors.accentSoft : colors.field,
            }]}>
            <Icon name={category.icon} size={15} color={id === item.id ? colors.accent : colors.muted} />
            <Text style={[styles.body, { flex: 1, fontWeight: "600" }]} numberOfLines={1}>{item.name}{project?.config[kind === "nodes" ? "customNodes" : kind].some(saved => saved.id === item.id) ? " · Project" : ""}</Text>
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
          {selectedNode && <>
            <Field label="Name" value={selectedNode.name} edit={name => updateNode({ ...selectedNode, name })} />
            <Field label="Description" value={selectedNode.description ?? ""} multiline
              hint="Shown when adding this node in the workflow editor."
              edit={description => updateNode({ ...selectedNode, description })} />
            <Toggle label="Enabled when added" value={selectedNode.step.enabled}
              edit={enabled => updateNode({ ...selectedNode, step: { ...selectedNode.step, enabled } })} />
            <Text style={styles.muted}>Choose an agent, add commands, or use both. The agent keeps its library provider, skills, and instructions.</Text>
            <Choices items={visibleAgents} selected={selectedNode.step.agentId ? [selectedNode.step.agentId] : []}
              empty="No agents in the library. Commands can run without an agent."
              change={agentId => updateNode({ ...selectedNode, step: { ...selectedNode.step, agentId } })} />
            {selectedNode.step.agentId && <Action label="Remove agent from node" quiet onPress={() =>
              updateNode({ ...selectedNode, step: { ...selectedNode.step, agentId: null } })} />}
            <Field label="Node instructions" value={selectedNode.step.instructions ?? ""} multiline
              hint="Passed to the chosen agent along with its library instructions and skills."
              edit={instructions => updateNode({ ...selectedNode, step: { ...selectedNode.step, instructions } })} />
            <Text style={styles.heading}>Commands</Text>
            {selectedNode.step.commands.map((item, index) => <View key={index} style={styles.section}>
              <CommandFields item={item} edit={command => updateNode({ ...selectedNode, step: { ...selectedNode.step,
                commands: selectedNode.step.commands.map((old, at) => at === index ? command : old) } })} />
              <Action label="Remove command" quiet onPress={() => updateNode({ ...selectedNode, step: { ...selectedNode.step,
                commands: selectedNode.step.commands.filter((_, at) => at !== index) } })} />
            </View>)}
            <Action label="Add command" icon="Plus" onPress={() => updateNode({ ...selectedNode, step: { ...selectedNode.step,
              commands: [...selectedNode.step.commands, commandDefaults()] } })} />
            <StepHooks step={selectedNode.step} hooks={hooks}
              edit={next => updateNode({ ...selectedNode, step: { ...next, stage: "custom" } })} />
          </>}
          {entry && (project ? (project.config[kind === "nodes" ? "customNodes" : kind].some(item => item.id === id) && <Action label="Use shared settings" icon="RotateCcw" quiet onPress={() => project.save({ ...project.config,
            [kind === "nodes" ? "customNodes" : kind]: project.config[kind === "nodes" ? "customNodes" : kind].filter(item => item.id !== id),
          })} />) : <>
            {usedBy.length > 0 && <Text style={styles.muted}>Used by {usedBy.join(", ")}. Detach these references before removing.</Text>}
            <Action label="Remove from library" disabled={usedBy.length > 0} onPress={remove} />
          </>)}
        </View>
      </View>
      </>}
    </View>
  );
}
