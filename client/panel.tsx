import { useRef, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useSettings, useWorkspace, type PluginHostNavigationActions, type PluginHostProps } from "@getpaseo/plugin/client";
import { catalogIssue, template, workflowLibrary, type Catalog, type Workflow } from "../shared/builder";
import { FlowEditor, Library, makeId } from "./builder";
import { Action, Section } from "./controls";
import { Runs } from "./runs";
import { RunSetup, type WorkspaceTarget } from "./run-setup";
import { useSelectedProject } from "./projects";
import { useWorkflowTheme } from "./theme";

type Tab = "Runs" | "Editor" | "Library";
const tabs = { Runs: "List", Editor: "Workflow", Library: "Library" } satisfies Record<Tab, string>;
const templateNames: Record<Workflow["kind"], string> = {
  default: "New default workflow", gitlab: "GitLab MR Repair", github: "GitHub PR Repair",
};

export function WorkflowPanel({ workspaceId, navigation, host }: {
  workspaceId?: string; navigation?: PluginHostNavigationActions; host: PluginHostProps["host"];
}) {
  const settings = useSettings(workflowLibrary);
  const workspace = useWorkspace(workspaceId ?? "", snapshot => ({
    id: snapshot.id, projectId: snapshot.projectId, directory: snapshot.directory, name: snapshot.title ?? snapshot.name,
  }), (left, right) => left?.id === right?.id && left?.projectId === right?.projectId &&
    left?.directory === right?.directory && left?.name === right?.name);
  return <Workbench key={workspaceId ?? host.id} settings={settings} workspace={workspace ?? undefined}
    hostId={host.id} openAgent={navigation && (agentId => navigation.openAgent({ agentId, serverId: host.id }))} />;
}

function Workbench({ workspace, settings, hostId, openAgent }: {
  workspace?: WorkspaceTarget; settings: ReturnType<typeof useSettings<typeof workflowLibrary.schema>>;
  hostId: string; openAgent?: (id: string) => void;
}) {
  const { colors, styles, focus } = useWorkflowTheme();
  const [tab, setTab] = useState<Tab>(workspace ? "Editor" : "Runs");
  const [width, setWidth] = useState(0);
  const [adding, setAdding] = useState(false);
  const [showHidden, setShowHidden] = useState(false);
  const [draft, setDraft] = useState<{ catalog: Catalog; revision: string } | null>(null);
  const [selected, select] = useState("");
  const [error, setError] = useState("");
  const [newRun, setNewRun] = useState(false);
  const [initialWorkflow, setInitialWorkflow] = useState<string>();
  const [runId, setRunId] = useState<string>();
  const saving = useRef(false);

  const library = draft?.catalog ?? (settings.status === "ready" ? settings.values : undefined);
  const hiddenCount = library?.workflows.filter(item => item.hidden).length ?? 0;
  const picker = library?.workflows.filter(item => showHidden || !item.hidden) ?? [];
  const selectedWorkflow = picker.find(item => item.id === selected) ?? picker[0];
  const projectName = useSelectedProject(hostId, selectedWorkflow?.projectId)?.displayName;
  const edit = (catalog: Catalog) => {
    if (!saving.current && settings.status === "ready") {
      setDraft(previous => ({ catalog, revision: previous?.revision ?? settings.revision }));
    }
  };
  const add = (kind: Workflow["kind"], source?: Workflow) => {
    if (!library) return;
    const id = makeId(library.workflows, "workflow");
    const workflow = source ? { ...source, id, hidden: false, name: `${source.name.slice(0, 85)} copy` }
      : template(kind, id, templateNames[kind]);
    const steps = workflow.steps.map(node => node.agentId && !library.agents.some(agent => agent.id === node.agentId)
      ? { ...node, agentId: null, enabled: false } : node);
    edit({ ...library, workflows: [...library.workflows, { ...workflow, steps }] });
    select(id);
    setAdding(false);
  };
  const save = async () => {
    if (!draft || saving.current || settings.status !== "ready") return;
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
  const setup = () => {
    setInitialWorkflow(tab === "Editor" ? selectedWorkflow?.id : undefined);
    setTab("Runs");
    setNewRun(true);
  };
  const editingError = error || (draft && settings.status === "ready" ? settings.saveError : null);
  const settingsNeeded = tab !== "Runs" || newRun;

  return (
    <ScrollView onLayout={event => setWidth(event.nativeEvent.layout.width)}
      style={{ flex: 1, backgroundColor: colors.background }}
      contentContainerStyle={{ width: "100%", maxWidth: 1360, alignSelf: "center", padding: width >= 600 ? 20 : 12, gap: 16 }}>
      <View style={[styles.row, { justifyContent: "space-between", gap: 12 }]}>
        <View style={[styles.row, { gap: 10 }]}>
          <View style={{ width: 34, height: 34, borderRadius: 9, backgroundColor: colors.primary,
            alignItems: "center", justifyContent: "center" }}>
            <Icon name="Workflow" size={18} color={colors.onPrimary} />
          </View>
          <Text accessibilityRole="header" style={styles.title}>Workflows</Text>
        </View>
        <View style={styles.row}>
          {draft && <Text style={styles.muted}>Unsaved changes</Text>}
          {draft && settings.status === "ready" && <>
            <Action label="Discard edits" quiet disabled={settings.saving} onPress={() => { setDraft(null); setError(""); }} />
            <Action label={settings.saving ? "Saving…" : "Save changes"} icon="Save" primary
              disabled={settings.saving} onPress={() => void save()} />
          </>}
          {!draft && !(tab === "Runs" && newRun) && <Action label="New run" icon="Plus" primary onPress={setup} />}
        </View>
      </View>
      <View accessibilityRole="tablist" accessibilityLabel="Workflows tabs"
        style={[styles.row, { gap: 4, borderBottomWidth: 1, borderColor: colors.border }]}>
        {(Object.keys(tabs) as Tab[]).map(item => <Pressable key={item} accessibilityRole="tab" aria-selected={item === tab}
          onPress={() => { setTab(item); setAdding(false); if (item === "Runs") setNewRun(false); }}
          style={[styles.row, focus, { paddingHorizontal: 13, paddingVertical: 10, gap: 7,
            borderBottomWidth: 2, borderColor: item === tab ? colors.accent : "transparent" }]}>
          <Icon name={tabs[item]} size={15} color={item === tab ? colors.text : colors.muted} />
          <Text style={[styles.body, { color: item === tab ? colors.text : colors.muted, fontWeight: "700" }]}>{item}</Text>
        </Pressable>)}
      </View>
      {editingError && <Text accessibilityLiveRegion="polite" selectable style={[styles.body, { color: colors.danger }]}>{editingError}</Text>}
      {settingsNeeded && !library && <Section title="Workflow library">
        <Text style={styles.body}>{settings.status === "loading" ? "Loading workflows…" : settings.status === "ready" ? "" : settings.error}</Text>
        {settings.status !== "loading" && <Action label="Reload library" onPress={() => void settings.reload()} />}
      </Section>}
      {tab === "Editor" && library && <>
        <View style={[styles.row, { justifyContent: "space-between" }]}>
          <View style={styles.row}>
            {picker.map(item => <Action key={item.id} label={item.name}
              icon={item.hidden ? "EyeOff" : item.projectId ? "FolderGit2" : "Globe"}
              active={item.id === selectedWorkflow?.id} onPress={() => select(item.id)} />)}
            {hiddenCount > 0 && <Action label={showHidden ? "Show visible only" : `Show hidden (${hiddenCount})`}
              icon={showHidden ? "EyeOff" : "Eye"} quiet onPress={() => setShowHidden(value => !value)} />}
          </View>
          <Action label="New workflow" icon="Plus" active={adding} onPress={() => setAdding(value => !value)} />
        </View>
        {adding && <View style={[styles.row, { alignSelf: "flex-end" }]}>
          <Action label="Add Default workflow" icon="Workflow" onPress={() => add("default")} />
          <Action label="Add GitHub workflow" icon="GitPullRequest" onPress={() => add("github")} />
          <Action label="Add GitLab workflow" icon="GitPullRequest" onPress={() => add("gitlab")} />
        </View>}
        {selectedWorkflow ? <>
          <Text style={styles.muted}>{selectedWorkflow.projectId ? projectName ?? "Paseo project" : "Global workflow"}</Text>
          <FlowEditor key={selectedWorkflow.id} hostId={hostId} workflow={selectedWorkflow} catalog={library}
            edit={workflow => edit({ ...library, workflows: library.workflows.map(item => item.id === workflow.id ? workflow : item) })}
            wide={width >= 920} copy={() => add(selectedWorkflow.kind, selectedWorkflow)}
            remove={() => edit({ ...library, workflows: library.workflows.filter(item => item.id !== selectedWorkflow.id) })} />
        </> : <Section title={hiddenCount ? "All workflows are hidden" : "No workflows"}>
          <Text style={styles.body}>{hiddenCount ? "Choose Show hidden to reveal them." : "Create a workflow to get started."}</Text>
        </Section>}
      </>}
      {tab === "Library" && library && <Library catalog={library} edit={edit} cwd={workspace?.directory} wide={width >= 800} />}
      {tab === "Runs" && (newRun ? library && <RunSetup catalog={library} hostId={hostId} workspace={workspace}
        initialWorkflow={initialWorkflow} unsaved={Boolean(draft)}
        launched={run => { setRunId(run.id); setNewRun(false); }} cancel={() => setNewRun(false)} />
        : <Runs runId={runId} choose={setRunId} openAgent={openAgent} newRun={setup} wide={width >= 785} />)}
    </ScrollView>
  );
}
