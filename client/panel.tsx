import { useEffect, useRef, useState } from "react";
import { Linking, ScrollView, Text, View } from "react-native";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useRpc, useSettings, useWorkspace, type PluginWorkspacePanelProps } from "@getpaseo/plugin/client";
import { catalogIssue, template, workflowAgents, workflowChain, workflowLibrary, workflowNodes, type AgentConfig, type Catalog, type Stage, type Workflow } from "../shared/builder";
import { read, runInput, start, stop, type Status } from "../shared/workflow";
import { FlowEditor, Library, makeId } from "./builder";
import { AgentChats, AgentOverrides } from "./run-agents";
import { Action, Field, Section } from "./controls";
import { useWorkflowTheme } from "./theme";

type Tab = "Editor" | "Library" | "Run";
const templateNames: Record<Workflow["kind"], string> = {
  default: "New default workflow", gitlab: "GitLab MR Repair", github: "GitHub PR Repair",
};
const tabIcons: Record<Tab, string> = { Editor: "Workflow", Library: "Library", Run: "Play" };

export function WorkflowPanel({ workspaceId, navigation, host }: PluginWorkspacePanelProps) {
  const { styles } = useWorkflowTheme();
  const settings = useSettings(workflowLibrary);
  if (settings.status !== "ready") {
    return (
      <View style={[styles.section, { flex: 1 }]}>
        <Text style={styles.heading}>Workflow Builder</Text>
        <Text style={styles.body}>{settings.status === "loading" ? "Loading workflows…" : settings.error}</Text>
        {settings.status !== "loading" && <Action label="Reload library" onPress={() => void settings.reload()} />}
      </View>
    );
  }
  return <Workbench key={workspaceId} workspaceId={workspaceId} settings={settings}
    openAgent={navigation && (agentId => navigation.openAgent({ agentId, serverId: host.id }))} />;
}

type ReadySettings = {
  values: Catalog;
  revision: string;
  saving: boolean;
  saveError: string | null;
  save: (values: Catalog, revision: string) => Promise<boolean>;
};

function Workbench({ workspaceId, settings, openAgent }: {
  workspaceId: string; settings: ReadySettings; openAgent?: (id: string) => void;
}) {
  const { colors, styles } = useWorkflowTheme();
  const [tab, setTab] = useState<Tab>("Editor");
  const [width, setWidth] = useState(0);
  const [adding, setAdding] = useState(false);
  const [showHidden, setShowHidden] = useState(false);
  const [draft, setDraft] = useState<{ catalog: Catalog; revision: string } | null>(null);
  const [selected, select] = useState("");
  const [error, setError] = useState("");
  const [input, setInput] = useState({ objective: "", title: "", remote: "origin", jobs: "", wait: "30" });
  const [status, setStatus] = useState<Status>({ phase: "idle", messages: [] });
  const [overrides, setOverrides] = useState<Record<string, AgentConfig[]>>({});
  const cwd = useWorkspace(workspaceId, workspace => workspace.directory) ?? undefined;
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const requestEpoch = useRef(0);
  const writing = useRef(false);
  const saving = useRef(false);
  const readRun = useRpc(read);
  const startRun = useRpc(start);
  const stopRun = useRpc(stop);

  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      const epoch = requestEpoch.current;
      try {
        if (!writing.current) {
          const next = await readRun({ workspaceId });
          if (!disposed && !writing.current && requestEpoch.current === epoch) {
            setStatus(next);
            setReady(true);
          }
        }
      } catch (problem) {
        if (!disposed) setError(String(problem));
      } finally {
        if (!disposed) timer = setTimeout(refresh, 2000);
      }
    };
    void refresh();
    return () => { disposed = true; clearTimeout(timer); };
  }, [readRun, workspaceId]);

  const library = draft?.catalog ?? settings.values;
  const visible = library.workflows.filter(item => !item.hidden);
  const hiddenCount = library.workflows.length - visible.length;
  const picker = showHidden ? library.workflows : visible;
  const selectedWorkflow = picker.find(item => item.id === selected) ?? picker[0];
  const active = status.phase === "running" || status.phase === "stopping";
  const add = (kind: Workflow["kind"], source?: Workflow) => {
    const id = makeId(library.workflows, "workflow");
    const workflow = source ? { ...source, id, hidden: false, name: `${source.name.slice(0, 85)} copy` }
      : template(kind, id, templateNames[kind]);
    const steps = workflow.steps.map(node => node.agentId && !library.agents.some(agent => agent.id === node.agentId)
      ? { ...node, agentId: null, enabled: false } : node);
    edit({ ...library, workflows: [...library.workflows, { ...workflow, steps }] });
    select(id);
    setAdding(false);
    setTab("Editor");
  };
  const edit = (catalog: Catalog) => {
    if (!saving.current) setDraft(previous => ({ catalog, revision: previous?.revision ?? settings.revision }));
  };
  const update = (workflow: Workflow) => edit({
    ...library, workflows: library.workflows.map(item => item.id === workflow.id ? workflow : item),
  });
  const discard = () => { setDraft(null); setError(""); };
  const save = async () => {
    if (!draft || saving.current) return;
    const issue = catalogIssue(draft.catalog);
    if (issue) { setError(issue); return; }
    saving.current = true;
    setError("");
    try {
      if (await settings.save(draft.catalog, draft.revision)) setDraft(null);
    } finally {
      saving.current = false;
    }
  };

  const act = async (action: () => Promise<Status>) => {
    if (writing.current) return;
    requestEpoch.current++;
    writing.current = true;
    setBusy(true);
    setError("");
    try {
      setStatus(await action());
    } catch (problem) {
      setError(String(problem));
    } finally {
      writing.current = false;
      setBusy(false);
    }
  };
  const chain = selectedWorkflow ? workflowChain(library, selectedWorkflow).workflows : [];
  const requestKind = chain.find(item => workflowNodes(item).enabled("mergeRequest"))?.kind;
  const requestTitle = requestKind === "github" ? "PR title" : requestKind === "gitlab" ? "MR title" : "PR/MR title";
  const steps = chain.flatMap(item => workflowNodes(item).ordered);
  const nodeEnabled = (key: Stage) => steps.some(step => step.stage === key && step.enabled);
  const agents = workflowAgents(library, chain);
  const runOverrides = (overrides[selectedWorkflow?.id ?? ""] ?? []).filter(config => agents.some(agent => agent.id === config.id));
  const launch = () => {
    if (!selectedWorkflow) return;
    const workflowId = selectedWorkflow.id;
    return act(async () => {
      const next = await startRun(runInput.parse({
        workspaceId, workflowId, objective: input.objective,
        title: input.title, remote: input.remote, waitMinutes: Number(input.wait),
        jobs: [...new Set(input.jobs.split("\n").map(job => job.trim()).filter(Boolean))],
        agentOverrides: runOverrides,
      }));
      setOverrides(previous => {
        const nextOverrides = { ...previous };
        delete nextOverrides[workflowId];
        return nextOverrides;
      });
      return next;
    });
  };
  const link = (url: string) => {
    if (/^https:\/\//i.test(url)) void Linking.openURL(url).catch(problem => setError(String(problem)));
  };
  const runningWorkflow = library.workflows.find(item => item.id === (status.activeWorkflowId ?? status.workflowId));
  const editingError = error || (draft ? settings.saveError : null);

  return (
    <ScrollView onLayout={event => setWidth(event.nativeEvent.layout.width)}
      style={{ flex: 1, backgroundColor: colors.background }}
      contentContainerStyle={{ padding: width >= 600 ? 20 : 12, gap: 16 }}>
      <View style={[styles.row, { justifyContent: "space-between", gap: 12 }]}>
        <View style={[styles.row, { gap: 10 }]}>
          <View style={{ width: 34, height: 34, borderRadius: 9, backgroundColor: colors.primary,
            alignItems: "center", justifyContent: "center" }}>
            <Icon name="Workflow" size={18} color={colors.onPrimary} />
          </View>
          <Text style={styles.title}>Workflows</Text>
        </View>
        <View style={styles.row}>
          {draft && <Text style={styles.muted}>Unsaved changes</Text>}
          {draft && <Action label="Discard edits" quiet disabled={settings.saving} onPress={discard} />}
          {draft && <Action label={settings.saving ? "Saving…" : "Save changes"} icon="Save" primary
            disabled={settings.saving} onPress={() => void save()} />}
          {!draft && tab !== "Run" && selectedWorkflow &&
            <Action label={active ? "View run" : "Set up run"} icon="Play" primary onPress={() => setTab("Run")} />}
        </View>
      </View>
      <View style={[styles.row, { justifyContent: "space-between", gap: 10 }]}>
        <View style={[styles.row, { backgroundColor: colors.panel, borderColor: colors.border, borderWidth: 1,
          padding: 3, gap: 2, borderRadius: 10 }]}>
          {(["Editor", "Library", "Run"] as const).map(item =>
            <Action key={item} label={item} icon={tabIcons[item]} quiet active={item === tab}
              onPress={() => { setTab(item); setAdding(false); }} />)}
        </View>
        {tab !== "Library" && <View style={styles.row}>
          {picker.map(item =>
            <Action key={item.id} label={item.name} icon={item.hidden ? "EyeOff" : undefined}
              active={item.id === selectedWorkflow?.id} onPress={() => select(item.id)} />)}
          {hiddenCount > 0 && <Action label={showHidden ? "Show visible only" : `Show hidden (${hiddenCount})`}
            icon={showHidden ? "EyeOff" : "Eye"} quiet onPress={() => setShowHidden(value => !value)} />}
          {tab === "Editor" && <Action label="New workflow" icon="Plus" active={adding} onPress={() => setAdding(value => !value)} />}
        </View>}
      </View>
      {adding && tab === "Editor" && <View style={[styles.row, { alignSelf: "flex-end" }]}>
        <Action label="Add Default workflow" icon="Workflow" onPress={() => add("default")} />
        <Action label="Add GitHub workflow" icon="GitPullRequest" onPress={() => add("github")} />
        <Action label="Add GitLab workflow" icon="GitPullRequest" onPress={() => add("gitlab")} />
      </View>}
      {editingError ? <Text accessibilityLiveRegion="polite" selectable style={[styles.body, { color: colors.danger }]}>{editingError}</Text> : null}
      {tab !== "Library" && !selectedWorkflow && <Section title={hiddenCount ? "All workflows are hidden" : "No workflows"}>
        <Text style={styles.body}>{hiddenCount ? "Choose Show hidden to reveal them." : "Create a workflow in the editor to get started."}</Text>
      </Section>}
      {tab === "Editor" && selectedWorkflow && (
        <FlowEditor key={selectedWorkflow.id} workflow={selectedWorkflow} catalog={library} edit={update}
          wide={width >= 920} activeStep={active && runningWorkflow?.id === selectedWorkflow.id ? status.step : undefined}
          copy={() => add(selectedWorkflow.kind, selectedWorkflow)}
          remove={() => edit({ ...library, workflows: library.workflows.filter(item => item.id !== selectedWorkflow.id) })} />
      )}
      {tab === "Library" && <Library catalog={library} edit={edit} cwd={cwd} wide={width >= 800} />}
      {tab === "Run" && (
        <>
          {active && status.agents?.length ? <AgentChats agents={status.agents} open={openAgent} /> : null}
          {active && !selectedWorkflow && <View style={styles.row}>
            <Action label="Stop run" disabled={busy || status.phase === "stopping"}
              onPress={() => void act(() => stopRun({ workspaceId }))} />
          </View>}
          {selectedWorkflow && <Section title={selectedWorkflow.name}>
            {chain.length > 1 && <Text style={styles.muted}>{chain.map(item => item.name).join(" → ")}</Text>}
            {chain.some(item => item.kind === "default") &&
              <Field label="Task" value={input.objective} edit={objective => setInput({ ...input, objective })} multiline />}
            {(nodeEnabled("commit") || nodeEnabled("mergeRequest")) &&
              <Field label={nodeEnabled("mergeRequest") ? (nodeEnabled("commit") ? `Commit message and ${requestTitle}` : requestTitle) : "Commit message"} value={input.title} edit={title => setInput({ ...input, title })} />}
            {(nodeEnabled("push") || nodeEnabled("mergeRequest") || nodeEnabled("watch") || nodeEnabled("branch")) &&
              <Field label="Git remote" value={input.remote} edit={remote => setInput({ ...input, remote })} />}
            {nodeEnabled("watch") && <>
              <Field label="Job names, one per line. Blank watches all jobs." value={input.jobs}
                edit={jobs => setInput({ ...input, jobs })} multiline />
              <Field label="CI timeout in minutes per commit" value={input.wait}
                edit={wait => setInput({ ...input, wait })} numeric />
            </>}
            {draft && <Text style={styles.muted}>Save your edits before running.</Text>}
            <View style={styles.row}>
              <Action label="Run workflow" icon="Play" primary
                disabled={!ready || busy || active || Boolean(draft) || !selectedWorkflow.enabled} onPress={() => void launch()} />
              {active && <Action label="Stop run" disabled={busy || status.phase === "stopping"}
                onPress={() => void act(() => stopRun({ workspaceId }))} />}
            </View>
          </Section>}
          {!active && selectedWorkflow && agents.length > 0 && (
            <AgentOverrides key={selectedWorkflow.id} agents={agents} skills={library.skills} overrides={runOverrides} cwd={cwd}
              change={next => setOverrides(previous => ({ ...previous, [selectedWorkflow.id]: next }))} />
          )}
          {!active && status.agents?.length ? <AgentChats agents={status.agents} open={openAgent} /> : null}
          {status.phase !== "idle" && (
            <Section title={`Run · ${status.phase}`}>
              {status.step && <Text style={styles.body}>{runningWorkflow?.name ? `${runningWorkflow.name} · ` : ""}{status.step}</Text>}
              {status.checkout && <Text style={styles.muted} selectable>{status.checkout}</Text>}
              <View style={styles.row}>
                {status.mergeRequestUrl && <Action label={/^https:\/\/github\.com\//i.test(status.mergeRequestUrl) ? "Open pull request" : "Open merge request"} onPress={() => link(status.mergeRequestUrl!)} />}
                {status.pipelineUrl && <Action label="Open CI run" onPress={() => link(status.pipelineUrl!)} />}
              </View>
              {status.messages.map((message, index) =>
                <Text selectable key={`${index}-${message}`} style={styles.muted}>{message}</Text>)}
            </Section>
          )}
        </>
      )}
    </ScrollView>
  );
}
