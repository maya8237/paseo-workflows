import { useRef, useState } from "react";
import { Text, View } from "react-native";
import { useRpc, useSettings } from "@getpaseo/plugin/client";
import { stageLabel, workflowAgents, workflowAvailable, workflowChain, workflowLaunchIssue, workflowNodes, type AgentConfig, type Catalog, type Stage } from "../shared/builder";
import { integrationIssue, integrationSettings } from "../shared/integrations";
import { runInput, start, type RunInput, type Status } from "../shared/workflow";
import { resolveWorkflowInputs, type InputValues } from "../shared/inputs";
import { schedulesSave, type Schedule } from "../shared/schedules";
import { ScheduleTiming, defaultCadence, cadenceIssue } from "./schedule-timing";
import { WorkflowInputs } from "./workflow-inputs";
import { AgentOverrides } from "./run-agents";
import { Action, Field, Section, Toggle } from "./controls";
import { useIntegrationCredentials } from "./integrations";
import { ProjectChoices, useSelectedProject } from "./projects";
import { useWorkflowTheme } from "./theme";
import { WorkflowPicker } from "./workflow-picker";
import { integrationDefaultVisible } from "../shared/integration-defaults";
import { worktreeSettings } from "../shared/worktrees";
import { catalogForProject } from "../shared/project-config";

export type WorkspaceTarget = { id: string; projectId?: string; directory: string; name: string };

export function RunSetup({ catalog, initialWorkflow, initialInput, initialObjective, workspace, hostId, unsaved, launched, scheduled, initialSchedule, scheduleByDefault, cancel }: {
  catalog: Catalog; initialWorkflow?: string; workspace?: WorkspaceTarget; hostId: string; unsaved: boolean;
  initialInput?: RunInput; initialObjective?: string;
  launched: (run: Status) => void; scheduled: () => void; initialSchedule?: Schedule; scheduleByDefault?: boolean; cancel: () => void;
}) {
  const { colors, styles } = useWorkflowTheme();
  const startRun = useRpc(start);
  const saveSchedule = useRpc(schedulesSave);
  const [timing, setTiming] = useState(initialSchedule || scheduleByDefault ? "schedule" : "now");
  const [cadence, setCadence] = useState(initialSchedule?.cadence ?? defaultCadence());
  const [scheduleName, setScheduleName] = useState(initialSchedule?.name ?? "");
  const integrations = useSettings(integrationSettings);
  const folders = useSettings(worktreeSettings);
  const { credentials } = useIntegrationCredentials();
  const [targetKind, setTargetKind] = useState<RunInput["target"]["kind"]>(initialSchedule?.target.kind ?? initialInput?.target.kind ?? (workspace ? "workspace" : "project"));
  const [checkoutMode, setCheckoutMode] = useState<RunInput["checkoutMode"]>(initialSchedule?.checkoutMode ?? initialInput?.checkoutMode ?? "current");
  const [automatic, setAutomatic] = useState(initialSchedule?.automatic ?? initialInput?.automatic ?? false);
  const [projectId, setProjectId] = useState(initialSchedule?.target.kind === "project" ? initialSchedule.target.projectId : initialInput?.target.kind === "project" ? initialInput.target.projectId : "");
  const [workspaceTargetId] = useState(initialInput?.target.kind === "workspace" ? initialInput.target.workspaceId : workspace?.id);
  const [directory, setDirectory] = useState(initialSchedule?.target.kind === "directory" ? initialSchedule.target.path : initialInput?.target.kind === "directory" ? initialInput.target.path : "");
  const [selected, select] = useState(initialSchedule?.workflowId ?? initialInput?.workflowId ?? initialWorkflow);
  const [showHidden, setShowHidden] = useState(Boolean(initialSchedule));
  const [showDelivery, setShowDelivery] = useState(false);
  const [input, setInput] = useState({ objective: initialSchedule?.objective ?? initialInput?.objective ?? initialObjective ?? "", title: initialSchedule?.title ?? initialInput?.title ?? "", remote: initialSchedule?.remote ?? initialInput?.remote ?? "origin", jobs: initialSchedule?.jobs?.join("\n") ?? initialInput?.jobs.join("\n") ?? "", wait: String(initialSchedule?.waitMinutes ?? initialInput?.waitMinutes ?? 30) });
  const [parameters, setParameters] = useState<InputValues>(initialSchedule?.parameters ?? initialInput?.parameters ?? {});
  const [overrides, setOverrides] = useState<Record<string, AgentConfig[]>>(initialSchedule ? { [initialSchedule.workflowId]: initialSchedule.agentOverrides ?? [] } : initialInput ? { [initialInput.workflowId]: initialInput.agentOverrides ?? [] } : {});
  const [busy, setBusy] = useState(false);
  const writing = useRef(false);
  const [error, setError] = useState("");
  const project = useSelectedProject(hostId, projectId);
  const projectDirectory = project?.rootPath;
  const plainProject = targetKind === "project" && project && project.kind !== "git";
  const activeProject = targetKind === "workspace" ? workspace?.projectId : targetKind === "project" ? projectId : undefined;
  const configuredCatalog = activeProject ? catalogForProject(catalog, activeProject) : catalog;
  const worktreeFolder = folders.status === "ready"
    ? folders.values.projects.find(item => item.projectId === activeProject)?.directory || folders.values.globalDirectory
    : "";
  const available = configuredCatalog.workflows.filter(item => workflowAvailable(item, activeProject)
    && integrationDefaultVisible(item, integrations.status === "ready" ? integrations.values : undefined, credentials));
  const hiddenCount = available.filter(item => item.hidden).length;
  const picker = available.filter(item => showHidden || !item.hidden);
  const workflow = picker.find(item => item.id === selected) ?? (initialSchedule && selected === initialSchedule.workflowId ? undefined : picker.find(item => item.enabled) ?? picker[0]);
  const fallback = workflow ? workflowChain(configuredCatalog, workflow).workflows : [];
  const switchIndex = fallback.findIndex(item => workflowNodes(item).ordered.some(call => call.stage === "call" && call.enabled && call.routes));
  const chain = switchIndex < 0 ? fallback : fallback.slice(0, switchIndex + 1);
  const possible = workflow && switchIndex >= 0
    ? [...new Map([fallback, workflowChain(configuredCatalog, workflow, "github").workflows,
      workflowChain(configuredCatalog, workflow, "gitlab").workflows].flat().map(item => [item.id, item])).values()]
    : chain;
  const launchIssue = workflowLaunchIssue(chain) ?? (integrations.status === "ready"
    ? chain.map(item => integrationIssue(item.kind, integrations.values, { github: credentials?.github })).find(Boolean)
    : integrations.status === "loading" ? undefined : "Integration settings are unavailable. Check Workflows → Settings → Host.");
  const integrationWarning = !launchIssue && integrations.status === "ready"
    ? chain.map(item => integrationIssue(item.kind, integrations.values, credentials)).find(Boolean) : undefined;
  const automaticDelivery = chain.some(item => item.autoRoute);
  const noProvider = credentials && integrations.status === "ready" &&
    !((credentials.github && integrations.values.github) || (credentials.gitlab && integrations.values.gitlab));
  const possibleDelivery = automaticDelivery && !noProvider;
  const steps = (automaticDelivery && noProvider ? chain : possible).flatMap(item => workflowNodes(item).ordered);
  const unconfiguredChecks = (automaticDelivery && noProvider ? chain : possible).flatMap(item => {
    const nodes = workflowNodes(item);
    return nodes.ordered.filter(step => step.enabled && ["check", "final"].includes(step.stage) && !step.commands.length
      && !(step.stage === "final" && nodes.enabled("check") && nodes.get("check")?.commands.length));
  });
  const nodeEnabled = (stage: Stage) => steps.some(step => step.stage === stage && step.enabled);
  const needsTask = possible.some(item => item.kind === "default");
  const requestKind = switchIndex < 0 ? chain.find(item => workflowNodes(item).enabled("mergeRequest"))?.kind : undefined;
  const requestTitle = requestKind === "github" ? "PR title" : requestKind === "gitlab" ? "MR title" : "PR/MR title";
  const editTitle = possibleDelivery || nodeEnabled("mergeRequest");
  const editRemote = switchIndex >= 0 || possibleDelivery || nodeEnabled("push") || nodeEnabled("mergeRequest") ||
    nodeEnabled("watch") || nodeEnabled("branch");
  const watchJobs = possibleDelivery || nodeEnabled("watch");
  const agents = workflowAgents(configuredCatalog, possible);
  const runOverrides = (overrides[workflow?.id ?? ""] ?? []).filter(config => agents.some(agent => agent.id === config.id));
  const cwd = targetKind === "directory" ? directory.trim() : targetKind === "workspace" ? workspace?.directory : projectDirectory;
  let target: RunInput["target"] | undefined;
  if (targetKind === "workspace" && workspaceTargetId) target = { kind: "workspace", workspaceId: workspaceTargetId };
  if (targetKind === "project" && projectId) target = { kind: "project", projectId };
  if (targetKind === "directory" && directory.trim()) target = { kind: "directory", path: directory };

  let inputIssue = "";
  let hasInputValues = false;
  try { hasInputValues = Object.keys(resolveWorkflowInputs(timing === "schedule" ? possible : chain, parameters)).length > 0; } catch (problem) { inputIssue = (problem as Error).message; }
  const timingIssue = timing === "schedule" ? (targetKind === "workspace" && workflow?.projectId
    ? "Choose Paseo project as the run location to schedule this project’s workflow." : cadenceIssue(cadence)) : "";

  const launch = async () => {
    if (!workflow || !target || writing.current) return;
    writing.current = true;
    setBusy(true);
    setError("");
    try {
      const parsed = runInput.safeParse({
        target, checkoutMode, automatic, workflowId: workflow.id, objective: input.objective, title: input.title, remote: input.remote,
        jobs: [...new Set(input.jobs.split("\n").map(job => job.trim()).filter(Boolean))],
        waitMinutes: Number(input.wait), agentOverrides: runOverrides, parameters,
      });
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        throw new Error(`${issue.path.join(" · ")}: ${issue.message}`);
      }
      if (timing === "schedule") {
        const scheduleTarget = parsed.data.target.kind === "workspace"
          ? { kind: "directory" as const, path: workspace!.directory } : parsed.data.target;
        await saveSchedule({ schedule: { ...parsed.data, target: scheduleTarget, id: initialSchedule?.id,
          name: scheduleName.trim() || workflow.name, enabled: initialSchedule?.enabled ?? true, cadence } });
        scheduled();
      } else launched(await startRun(parsed.data));
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem));
    } finally {
      writing.current = false;
      setBusy(false);
    }
  };

  return <View style={[styles.stack, { width: "100%", maxWidth: 810, alignSelf: "center" }]}>
    <Section title="Start workflow">
      <View style={styles.row}>
        {!initialSchedule && <Action label="Run now" icon="Play" active={timing === "now"} onPress={() => setTiming("now")} />}
        <Action label="Schedule" icon="CalendarClock" active={timing === "schedule"} onPress={() => setTiming("schedule")} />
      </View>
      <Toggle label="Automatic mode · no questions or push approvals" value={automatic} edit={setAutomatic} />
      {automatic && <Text style={styles.muted}>Agents make reasonable choices, retry missing review verdicts, and continue without waiting for you. Blocked tools may still stop the run.</Text>}
    </Section>
    <Section title="Run location">
      <View style={styles.row}>
        {workspace && <Action label="This workspace" active={targetKind === "workspace"} icon="PanelsTopLeft"
          onPress={() => setTargetKind("workspace")} />}
        <Action label="Paseo project" active={targetKind === "project"} icon="FolderGit2" onPress={() => setTargetKind("project")} />
        <Action label="Directory" active={targetKind === "directory"} icon="Folder" onPress={() => setTargetKind("directory")} />
      </View>
      {targetKind === "project" && <ProjectChoices hostId={hostId} value={projectId} choose={setProjectId} />}
      {targetKind === "workspace" && <Text style={styles.muted}>{workspace?.id === workspaceTargetId ? workspace?.name : "Saved workspace"}</Text>}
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
          ? "Creates a separate checkout and workspace from the current commit. Uncommitted files stay in the original checkout."
          : "Runs in the selected folder and reuses its workspace. Use this for an existing PR or MR branch."}</Text>
        {checkoutMode === "worktree" && <Text style={styles.muted} selectable>Worktree folder: {worktreeFolder || "Paseo plugin data directory"}. Change the global folder in Settings → Host or this project's folder in Settings → Project → Project defaults.</Text>}
        {targetKind === "directory" && <Text style={styles.muted}>Folders without Git run in place and require Git delivery steps to be off.</Text>}
      </>}
    </Section>
    <Section title="Workflow">
      <WorkflowPicker workflows={picker} selected={workflow} choose={select} empty="No workflows are available at this location." />
      {hiddenCount > 0 && <View style={styles.row}><Action label={showHidden ? "Show visible only" : `Show hidden (${hiddenCount})`}
        icon={showHidden ? "EyeOff" : "Eye"} quiet onPress={() => setShowHidden(value => !value)} /></View>}
      {chain.length > 1 && <Text style={styles.muted}>{chain.map(item => item.name).join(" → ")}</Text>}
      {initialSchedule && !workflow && <Text style={[styles.body, { color: colors.danger }]}>This schedule’s workflow is unavailable at this location. Choose a replacement.</Text>}
      {unconfiguredChecks.length > 0 && <Text style={styles.muted}>No automated check commands are configured for {unconfiguredChecks.map(step => stageLabel(step.stage, "default")).join(", ")}. Add commands in the Editor to validate changes.</Text>}
      {launchIssue && <Text style={[styles.body, { color: colors.danger }]}>{launchIssue}</Text>}
      {integrationWarning && <Text accessibilityLiveRegion="polite" style={[styles.body, { color: colors.danger }]}>{integrationWarning}</Text>}
      {automaticDelivery && <Text style={styles.muted}>{noProvider
        ? "No Git integration with credentials is enabled. This workflow can run locally."
        : "Delivery uses the workflow matching the Git remote when that integration has credentials."}</Text>}
      {!automaticDelivery && switchIndex >= 0 && <Text style={styles.muted}>The selected Git remote determines the Switch route.</Text>}
      <WorkflowInputs workflows={possible} values={parameters} edit={setParameters} />
      {needsTask && <Field label={hasInputValues ? "Task (optional with workflow inputs)" : "Task"} value={input.objective} edit={objective => setInput({ ...input, objective })} multiline />}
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
    {workflow && agents.length > 0 && <AgentOverrides key={workflow.id} agents={agents} skills={configuredCatalog.skills}
      overrides={runOverrides} cwd={cwd}
      change={next => setOverrides(previous => ({ ...previous, [workflow.id]: next }))} />}
    {timing === "schedule" && <>
      <Field label="Schedule name (optional)" placeholder={workflow?.name} value={scheduleName} edit={setScheduleName} />
      <ScheduleTiming cadence={cadence} change={setCadence} />
      {timingIssue && <Text style={styles.muted}>{timingIssue}</Text>}
    </>}
    {unsaved && <Text style={styles.muted}>Save your edits before running.</Text>}
    {inputIssue && <Text style={styles.muted}>{inputIssue}</Text>}
    {error && <Text accessibilityLiveRegion="polite" selectable style={[styles.body, { color: colors.danger }]}>{error}</Text>}
    <View style={styles.row}>
      <Action label={busy ? (timing === "schedule" ? "Saving…" : "Starting…") : timing === "schedule" ? "Save schedule" : "Run workflow"} icon={timing === "schedule" ? "CalendarClock" : "Play"} primary
        disabled={busy || unsaved || integrations.status !== "ready" || !target || !workflow?.enabled ||
          Boolean(launchIssue || inputIssue || timingIssue) || (needsTask && !hasInputValues && !input.objective.trim())}
        onPress={() => void launch()} />
      <Action label="Cancel" quiet disabled={busy} onPress={cancel} />
    </View>
  </View>;
}
