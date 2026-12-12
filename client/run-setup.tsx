import { useRef, useState } from "react";
import { Text, View } from "react-native";
import { useRpc, useSettings } from "@getpaseo/plugin/client";
import { workflowAgents, workflowAvailable, workflowChain, workflowLaunchIssue, workflowNodes, type AgentConfig, type Catalog, type Stage } from "../shared/builder";
import { integrationIssue, integrationSettings } from "../shared/integrations";
import { runInput, start, type RunInput, type Status } from "../shared/workflow";
import { resolveWorkflowInputs, workflowInputFields, type InputValues } from "../shared/inputs";
import { WorkflowInputs } from "./workflow-inputs";
import { AgentOverrides } from "./run-agents";
import { Action, Field, Section } from "./controls";
import { useIntegrationCredentials } from "./integrations";
import { ProjectChoices, useSelectedProject } from "./projects";
import { useWorkflowTheme } from "./theme";
import { WorkflowPicker } from "./workflow-picker";
import { integrationDefaultVisible } from "../shared/integration-defaults";

export type WorkspaceTarget = { id: string; projectId: string; directory: string; name: string };

export function RunSetup({ catalog, initialWorkflow, workspace, hostId, unsaved, launched, cancel }: {
  catalog: Catalog; initialWorkflow?: string; workspace?: WorkspaceTarget; hostId: string; unsaved: boolean;
  launched: (run: Status) => void; cancel: () => void;
}) {
  const { colors, styles } = useWorkflowTheme();
  const startRun = useRpc(start);
  const integrations = useSettings(integrationSettings);
  const { credentials } = useIntegrationCredentials();
  const [targetKind, setTargetKind] = useState<RunInput["target"]["kind"]>(workspace ? "workspace" : "project");
  const [checkoutMode, setCheckoutMode] = useState<RunInput["checkoutMode"]>("worktree");
  const [projectId, setProjectId] = useState("");
  const [directory, setDirectory] = useState("");
  const [selected, select] = useState(initialWorkflow);
  const [showHidden, setShowHidden] = useState(false);
  const [showDelivery, setShowDelivery] = useState(false);
  const [input, setInput] = useState({ objective: "", title: "", remote: "origin", jobs: "", wait: "30" });
  const [parameters, setParameters] = useState<InputValues>({});
  const [overrides, setOverrides] = useState<Record<string, AgentConfig[]>>({});
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  const [error, setError] = useState("");
  const project = useSelectedProject(hostId, projectId);
  const projectDirectory = project?.rootPath;
  const plainProject = targetKind === "project" && project && project.kind !== "git";
  const activeProject = targetKind === "workspace" ? workspace?.projectId : targetKind === "project" ? projectId : undefined;
  const available = catalog.workflows.filter(item => workflowAvailable(item, activeProject)
    && integrationDefaultVisible(item, integrations.status === "ready" ? integrations.values : undefined, credentials));
  const hiddenCount = available.filter(item => item.hidden).length;
  const picker = available.filter(item => showHidden || !item.hidden);
  const workflow = picker.find(item => item.id === selected) ?? picker.find(item => item.enabled) ?? picker[0];
  const fallback = workflow ? workflowChain(catalog, workflow).workflows : [];
  const switchIndex = fallback.findIndex(item => {
    const call = workflowNodes(item).get("call");
    return call?.enabled && call.routes;
  });
  const chain = switchIndex < 0 ? fallback : fallback.slice(0, switchIndex + 1);
  const possible = workflow && switchIndex >= 0
    ? [...new Map([fallback, workflowChain(catalog, workflow, "github").workflows,
      workflowChain(catalog, workflow, "gitlab").workflows].flat().map(item => [item.id, item])).values()]
    : chain;
  const launchIssue = workflowLaunchIssue(chain) ?? (integrations.status === "ready"
    ? chain.map(item => integrationIssue(item.kind, integrations.values, { github: credentials?.github })).find(Boolean)
    : integrations.status === "loading" ? undefined : "Integration settings are unavailable. Check Plugin Settings.");
  const integrationWarning = !launchIssue && integrations.status === "ready"
    ? chain.map(item => integrationIssue(item.kind, integrations.values, credentials)).find(Boolean) : undefined;
  const automaticDelivery = chain.some(item => item.autoRoute);
  const noProvider = credentials && integrations.status === "ready" &&
    !((credentials.github && integrations.values.github) || (credentials.gitlab && integrations.values.gitlab));
  const possibleDelivery = automaticDelivery && !noProvider;
  const steps = (automaticDelivery && noProvider ? chain : possible).flatMap(item => workflowNodes(item).ordered);
  const nodeEnabled = (stage: Stage) => steps.some(step => step.stage === stage && step.enabled);
  const needsTask = possible.some(item => item.kind === "default");
  const requestKind = switchIndex < 0 ? chain.find(item => workflowNodes(item).enabled("mergeRequest"))?.kind : undefined;
  const requestTitle = requestKind === "github" ? "PR title" : requestKind === "gitlab" ? "MR title" : "PR/MR title";
  const editTitle = possibleDelivery || nodeEnabled("mergeRequest");
  const editRemote = switchIndex >= 0 || possibleDelivery || nodeEnabled("push") || nodeEnabled("mergeRequest") ||
    nodeEnabled("watch") || nodeEnabled("branch");
  const watchJobs = possibleDelivery || nodeEnabled("watch");
  const agents = workflowAgents(catalog, possible);
  const runOverrides = (overrides[workflow?.id ?? ""] ?? []).filter(config => agents.some(agent => agent.id === config.id));
  const cwd = targetKind === "directory" ? directory.trim() : targetKind === "workspace" ? workspace?.directory : projectDirectory;
  let target: RunInput["target"] | undefined;
  if (targetKind === "workspace" && workspace) target = { kind: "workspace", workspaceId: workspace.id };
  if (targetKind === "project" && projectId) target = { kind: "project", projectId };
  if (targetKind === "directory" && directory.trim()) target = { kind: "directory", path: directory };

  let inputIssue = "";
  try { resolveWorkflowInputs(chain, parameters); } catch (problem) { inputIssue = (problem as Error).message; }
  const hasInputs = workflowInputFields(possible).length > 0;

  const launch = async () => {
    if (!workflow || !target || writing.current) return;
    writing.current = true;
    setBusy(true);
    setError("");
    try {
      const parsed = runInput.safeParse({
        target, checkoutMode, workflowId: workflow.id, objective: input.objective, title: input.title, remote: input.remote,
        jobs: [...new Set(input.jobs.split("\n").map(job => job.trim()).filter(Boolean))],
        waitMinutes: Number(input.wait), agentOverrides: runOverrides, parameters,
      });
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        throw new Error(`${issue.path.join(" · ")}: ${issue.message}`);
      }
      launched(await startRun(parsed.data));
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem));
    } finally {
      writing.current = false;
      setBusy(false);
    }
  };

  return <View style={[styles.stack, { width: "100%", maxWidth: 810, alignSelf: "center" }]}>
    <Section title="Run location">
      <View style={styles.row}>
        {workspace && <Action label="This workspace" active={targetKind === "workspace"} icon="PanelsTopLeft"
          onPress={() => setTargetKind("workspace")} />}
        <Action label="Paseo project" active={targetKind === "project"} icon="FolderGit2" onPress={() => setTargetKind("project")} />
        <Action label="Directory" active={targetKind === "directory"} icon="Folder" onPress={() => setTargetKind("directory")} />
      </View>
      {targetKind === "project" && <ProjectChoices hostId={hostId} value={projectId} choose={setProjectId} />}
      {targetKind === "workspace" && workspace && <Text style={styles.muted}>{workspace.name}</Text>}
      {targetKind === "directory" ? <>
        <Field label="Directory path" placeholder="/path/to/directory" hint="Enter an absolute path on the Paseo host."
          value={directory} edit={setDirectory} />
      </> : cwd && <Text style={styles.muted} selectable>{cwd}</Text>}
      {plainProject ? <Text style={styles.muted}>This project runs in place. Git delivery requires a Git checkout.</Text> : <>
        <Text style={styles.body}>Checkout</Text>
        <View style={styles.row}>
          <Action label="New worktree" icon="GitBranchPlus" active={checkoutMode === "worktree"} onPress={() => setCheckoutMode("worktree")} />
          <Action label="Current checkout" icon="FolderOpen" active={checkoutMode === "current"} onPress={() => setCheckoutMode("current")} />
        </View>
        <Text style={styles.muted}>{checkoutMode === "worktree"
          ? "Starts from the selected checkout’s current commit. Uncommitted files stay in the original checkout."
          : "Runs in the selected folder. Use this to work on an existing PR or MR branch."}</Text>
        {targetKind === "directory" && <Text style={styles.muted}>Folders without Git run in place and require Git delivery steps to be off.</Text>}
      </>}
    </Section>
    <Section title="Workflow">
      <WorkflowPicker workflows={picker} selected={workflow} choose={select} empty="No workflows are available at this location." />
      {hiddenCount > 0 && <View style={styles.row}><Action label={showHidden ? "Show visible only" : `Show hidden (${hiddenCount})`}
        icon={showHidden ? "EyeOff" : "Eye"} quiet onPress={() => setShowHidden(value => !value)} /></View>}
      {chain.length > 1 && <Text style={styles.muted}>{chain.map(item => item.name).join(" → ")}</Text>}
      {launchIssue && <Text style={[styles.body, { color: colors.danger }]}>{launchIssue}</Text>}
      {integrationWarning && <Text accessibilityLiveRegion="polite" style={[styles.body, { color: colors.danger }]}>{integrationWarning}</Text>}
      {automaticDelivery && <Text style={styles.muted}>{noProvider
        ? "No Git integration with credentials is enabled. This workflow can run locally."
        : "Delivery uses the workflow matching the Git remote when that integration has credentials."}</Text>}
      {!automaticDelivery && switchIndex >= 0 && <Text style={styles.muted}>The selected Git remote determines the Switch route.</Text>}
      <WorkflowInputs workflows={possible} values={parameters} edit={setParameters} />
      {needsTask && <Field label={hasInputs ? "Task (optional with workflow inputs)" : "Task"} value={input.objective} edit={objective => setInput({ ...input, objective })} multiline />}
      {watchJobs && <>
        <Field label="Job names" hint="Enter one name per line. Leave blank to watch all jobs." value={input.jobs}
          edit={jobs => setInput({ ...input, jobs })} multiline />
      </>}
      {(editTitle || editRemote) && <View style={styles.row}>
        <Action label="Delivery options" icon={showDelivery ? "ChevronDown" : "ChevronRight"} active={showDelivery} quiet
          onPress={() => setShowDelivery(value => !value)} />
      </View>}
      {showDelivery && <>
        {editTitle && <Field label={`${requestTitle} (optional)`}
          placeholder={needsTask ? input.objective.trim().split("\n")[0] || "Uses the first line of the task" : workflow?.name}
          value={input.title} edit={title => setInput({ ...input, title })} />}
        {editRemote && <Field label="Git remote" value={input.remote} edit={remote => setInput({ ...input, remote })} />}
        {watchJobs &&
        <Field label="CI timeout in minutes per commit" value={input.wait} edit={wait => setInput({ ...input, wait })} numeric />
        }
      </>}
    </Section>
    {workflow && agents.length > 0 && <AgentOverrides key={workflow.id} agents={agents} skills={catalog.skills}
      overrides={runOverrides} cwd={cwd}
      change={next => setOverrides(previous => ({ ...previous, [workflow.id]: next }))} />}
    {unsaved && <Text style={styles.muted}>Save your edits before running.</Text>}
    {inputIssue && <Text style={styles.muted}>{inputIssue}</Text>}
    {error && <Text accessibilityLiveRegion="polite" selectable style={[styles.body, { color: colors.danger }]}>{error}</Text>}
    <View style={styles.row}>
      <Action label={busy ? "Starting…" : "Run workflow"} icon="Play" primary
        disabled={busy || unsaved || integrations.status !== "ready" || !target || !workflow?.enabled ||
          Boolean(launchIssue || inputIssue) || (needsTask && !hasInputs && !input.objective.trim())}
        onPress={() => void launch()} />
      <Action label="Cancel" quiet disabled={busy} onPress={cancel} />
    </View>
  </View>;
}
