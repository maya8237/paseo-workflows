import { useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";
import { Icon } from "@getpaseo/plugin/client/ui";
import { useRpc, useSettings, useSubscription, useWorkspace, type PluginHostNavigationActions, type PluginHostProps } from "@getpaseo/plugin/client";
import { catalogIssue, type WorkflowTemplate, type Catalog, type Workflow } from "../shared/builder";
import { saveCatalog, watchCatalog, type CatalogSnapshot } from "../shared/catalog";
import { FlowEditor, Library, makeWorkflow } from "./builder";
import { SettingsHub } from "./settings-hub";
import { WorkflowSettings } from "./workflow-settings";
import { Action, Field, Section } from "./controls";
import { Runs } from "./runs";
import type { Schedule } from "../shared/schedules";
import { Schedules } from "./schedules";
import { RunSetup, type WorkspaceTarget } from "./run-setup";
import { useWorkflowTheme } from "./theme";
import { WorkflowPicker } from "./workflow-picker";
import { integrationSettings } from "../shared/integrations";
import { integrationDefaultVisible } from "../shared/integration-defaults";
import type { RunInput } from "../shared/workflow";
import { exportWorkflow, importWorkflow } from "../shared/share";
import { useIntegrationCredentials } from "./integrations";
import { consumeWorkflowLaunch, useWorkflowLaunch, type WorkflowLaunch } from "./workflow-launch";

type Tab = "Editor" | "Runs" | "Library" | "Settings";
const tabs = { Editor: "Workflow", Runs: "List", Library: "Library", Settings: "Settings2" } satisfies Record<Tab, string>;

function EditorMenuItem({ label, icon, onPress, disabled }: {
  label: string; icon: string; onPress: () => void; disabled?: boolean;
}) {
  const { colors, styles, focus } = useWorkflowTheme();
  return <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }}
    disabled={disabled} onPress={onPress} style={({ pressed }) => [focus, { flexDirection: "row", alignItems: "center",
      gap: 10, paddingHorizontal: 10, paddingVertical: 9, borderRadius: 6,
      backgroundColor: pressed ? colors.field : "transparent", opacity: disabled ? 0.45 : 1 }]}>
    <Icon name={icon} size={15} color={colors.muted} />
    <Text style={styles.body}>{label}</Text>
  </Pressable>;
}

export function WorkflowPanel({ workspaceId, navigation, host, params }: {
  workspaceId?: string; navigation?: PluginHostNavigationActions; host: PluginHostProps["host"];
  params?: Readonly<Record<string, string | number>>;
}) {
  const workspace = useWorkspace(workspaceId ?? "", snapshot => ({
    id: snapshot.id, projectId: snapshot.projectId ?? undefined, directory: snapshot.directory, name: snapshot.title ?? snapshot.name,
  }), (left, right) => left?.id === right?.id && left?.projectId === right?.projectId &&
    left?.directory === right?.directory && left?.name === right?.name);
  const launch = useWorkflowLaunch(workspaceId);
  return <Workbench key={`${workspaceId ?? host.id}/${params?.newRun ?? ""}/${params?.objective ?? ""}/${params?.runId ?? ""}/${params?.launchId ?? ""}`}
    workspace={workspace ?? undefined} initialNewRun={params?.newRun === "1"} initialObjective={String(params?.objective ?? "")}
    initialRunId={typeof params?.runId === "string" ? params.runId : undefined} launch={launch} launchWorkspaceId={workspaceId}
    hostId={host.id} openAgent={navigation && (agentId => navigation.openAgent({ agentId, serverId: host.id }))} />;
}

function Workbench({ workspace, hostId, openAgent, initialNewRun, initialObjective, initialRunId, launch, launchWorkspaceId }: {
  workspace?: WorkspaceTarget;
  hostId: string; openAgent?: (id: string) => void;
  initialNewRun?: boolean; initialObjective?: string; initialRunId?: string;
  launch?: WorkflowLaunch; launchWorkspaceId?: string;
}) {
  const { colors, styles, focus } = useWorkflowTheme();
  const [tab, setTab] = useState<Tab>(initialNewRun || initialRunId ? "Runs" : workspace ? "Editor" : "Runs");
  const [width, setWidth] = useState(0);
  const [adding, setAdding] = useState(false);
  const [duplicateSource, setDuplicateSource] = useState("");
  const [sharing, setSharing] = useState(false);
  const [shareText, setShareText] = useState("");
  const [importText, setImportText] = useState("");
  const [showHidden, setShowHidden] = useState(false);
  const [editorMenu, setEditorMenu] = useState(false);
  const [managing, setManaging] = useState(false);
  const [draft, setDraft] = useState<{ catalog: Catalog; revision: string } | null>(null);
  const [selected, select] = useState("");
  const [error, setError] = useState("");
  const [newRun, setNewRun] = useState(Boolean(initialNewRun));
  const [runFormKey, setRunFormKey] = useState(0);
  const [runObjective, setRunObjective] = useState(initialObjective ?? "");
  const [editingSchedule, setEditingSchedule] = useState<Schedule>();
  const [scheduleByDefault, setScheduleByDefault] = useState(false);
  const [initialWorkflow, setInitialWorkflow] = useState<string>();
  const [initialRunInput, setInitialRunInput] = useState<RunInput>();
  const [runId, setRunId] = useState<string | undefined>(initialRunId);
  useEffect(() => {
    if (!launch || !launchWorkspaceId) return;
    setTab("Runs");
    setNewRun(true);
    setEditingSchedule(undefined);
    setScheduleByDefault(false);
    setInitialWorkflow(undefined);
    setInitialRunInput(undefined);
    setRunObjective(launch.objective);
    setRunFormKey(key => key + 1);
    consumeWorkflowLaunch(launchWorkspaceId, launch.id);
  }, [launch, launchWorkspaceId]);
  const saving = useRef(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const [snapshot, setSnapshot] = useState<CatalogSnapshot>();
  const [refresh, reloadLibrary] = useState(0);
  const connection = useSubscription(watchCatalog, { refresh }, setSnapshot);
  const writeCatalog = useRpc(saveCatalog);
  const integrations = useSettings(integrationSettings);
  const { credentials } = useIntegrationCredentials();

  const library = draft?.catalog ?? snapshot?.values;
  const visible = library?.workflows.filter(item => integrationDefaultVisible(item,
    integrations.status === "ready" ? integrations.values : undefined, credentials)) ?? [];
  const hiddenCount = visible.filter(item => item.hidden).length;
  const picker = visible.filter(item => showHidden || !item.hidden);
  const selectedWorkflow = picker.find(item => item.id === selected) ?? picker[0];
  const edit = (catalog: Catalog) => {
    if (!saving.current && snapshot) {
      setDraft(previous => ({ catalog, revision: previous?.revision ?? snapshot.revision }));
    }
  };
  const add = (kind: WorkflowTemplate, source?: Workflow) => {
    if (!library) return;
    const workflow = makeWorkflow(library, kind, source ? `${source.name.slice(0, 85)} copy` : "New workflow", source);
    edit({ ...library, workflows: [...library.workflows, workflow] });
    select(workflow.id);
    setAdding(false);
  };
  const save = async () => {
    if (!draft || saving.current || !snapshot) return;
    const issue = catalogIssue(draft.catalog);
    if (issue) { setError(issue); return; }
    saving.current = true;
    setSavingDraft(true);
    setError("");
    try {
      await writeCatalog({ revision: draft.revision, values: draft.catalog });
      setDraft(null);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem));
    } finally {
      saving.current = false;
      setSavingDraft(false);
    }
  };
  const setup = () => {
    setEditorMenu(false);
    setRunObjective("");
    setEditingSchedule(undefined);
    setInitialRunInput(undefined);
    setScheduleByDefault(false);
    setInitialWorkflow(tab === "Editor" ? selectedWorkflow?.id : undefined);
    setTab("Runs");
    setNewRun(true);
  };
  const connectionError = connection.status === "error" ? connection.error.message
    : connection.status === "closed" ? "The workflow library disconnected." : "";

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
          {draft && <Text style={styles.muted}>Unsaved library edits</Text>}
          {draft && <>
            <Action label="Discard edits" quiet disabled={savingDraft} onPress={() => { setDraft(null); setError(""); }} />
            <Action label={savingDraft ? "Saving…" : "Save changes"} icon="Save" primary
              disabled={savingDraft} onPress={() => void save()} />
          </>}
          {!draft && tab !== "Editor" && !(tab === "Runs" && newRun) && <Action label="New run" icon="Plus" primary onPress={setup} />}
        </View>
      </View>
      <View accessibilityRole="tablist" accessibilityLabel="Workflows tabs"
        style={[styles.row, { gap: 4, borderBottomWidth: 1, borderColor: colors.border }]}>
        {(Object.keys(tabs) as Tab[]).map(item => <Pressable key={item} accessibilityRole="tab" aria-selected={item === tab}
          onPress={() => { setTab(item); setAdding(false); setEditorMenu(false); if (item === "Runs") setNewRun(false); }}
          style={[styles.row, focus, { paddingHorizontal: 13, paddingVertical: 10, gap: 7,
            borderBottomWidth: 2, borderColor: item === tab ? colors.accent : "transparent" }]}>
          <Icon name={tabs[item]} size={15} color={item === tab ? colors.text : colors.muted} />
          <Text style={[styles.body, { color: item === tab ? colors.text : colors.muted, fontWeight: "700" }]}>{item}</Text>
        </Pressable>)}
      </View>
      {error && <Text accessibilityLiveRegion="polite" selectable style={[styles.body, { color: colors.danger }]}>{error}</Text>}
      {(!library || connectionError) && <Section title="Workflow library">
        <Text style={styles.body}>{connectionError || "Loading workflows…"}</Text>
        {connectionError && <Action label="Reload library" onPress={() => reloadLibrary(previous => previous + 1)} />}
      </Section>}
      {tab === "Editor" && library && (managing ? <>
        <View style={styles.row}><Action label="Back to editor" icon="ArrowLeft" onPress={() => setManaging(false)} /></View>
        <WorkflowSettings />
      </> : <>
        <View style={[styles.row, { alignItems: "flex-start", justifyContent: "space-between", zIndex: 40 }]}>
          {picker.length > 0 && <View style={{ flexShrink: 1, minWidth: 0, maxWidth: "100%" }}>
            <WorkflowPicker workflows={picker} selected={selectedWorkflow} compact
              choose={id => { select(id); setSharing(false); setAdding(false); setEditorMenu(false); }} empty="No visible workflows." />
          </View>}
          <View style={styles.row}>
            <Action label="Run workflow" icon="Play" primary
              accessibilityLabel={selectedWorkflow ? `Run ${selectedWorkflow.name}` : "Run selected workflow"}
              disabled={!selectedWorkflow?.enabled || Boolean(draft) || Boolean(connectionError)} onPress={setup} />
            <View style={{ position: "relative", zIndex: 50 }}>
              <Action label="More" icon="Ellipsis" accessibilityLabel="More workflow actions" active={editorMenu}
                onPress={() => setEditorMenu(value => !value)} />
              {editorMenu && <View style={{ position: "absolute", top: 40, right: 0, width: 190, padding: 7, gap: 4,
                borderRadius: 10, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.panel,
                boxShadow: "0 8px 28px rgba(0,0,0,0.14)" }}>
                <EditorMenuItem label={adding ? "Close new workflow" : "New workflow"} icon="Plus" onPress={() => {
                  setEditorMenu(false); setDuplicateSource(""); setSharing(false); setAdding(value => !value);
                }} />
                <EditorMenuItem label={sharing ? "Close sharing" : "Share or import"} icon="Share2" onPress={() => {
                  setEditorMenu(false); setAdding(false); setSharing(value => !value);
                  if (!sharing && selectedWorkflow) {
                    try { setShareText(exportWorkflow(library, selectedWorkflow.id)); setError(""); }
                    catch (problem) { setError(String(problem)); }
                  }
                }} />
                {hiddenCount > 0 && <EditorMenuItem label={showHidden ? "Show visible only" : `Show hidden (${hiddenCount})`}
                  icon={showHidden ? "EyeOff" : "Eye"} onPress={() => { setEditorMenu(false); setShowHidden(value => !value); }} />}
                <EditorMenuItem label="Manage workflows" icon="History" disabled={Boolean(draft)}
                  onPress={() => { setEditorMenu(false); setAdding(false); setSharing(false); setManaging(true); }} />
              </View>}
            </View>
          </View>
        </View>
        {sharing && <Section title="Share workflows">
          <View style={[styles.row, { justifyContent: "flex-end" }]}><Action label="Close" icon="X" quiet onPress={() => setSharing(false)} /></View>
          <Text style={styles.muted}>Copy this bundle to share the selected workflow. It includes called workflows and their custom node definitions, agents, skills, and hooks. Review instructions before sharing.</Text>
          <ScrollView style={{ maxHeight: 180 }}><Text selectable style={styles.muted}>{shareText}</Text></ScrollView>
          <Field label="Paste a workflow bundle" value={importText} edit={setImportText} multiline
            hint="Import creates a copy when an ID already exists. Project scope is removed so you can choose where to use it." />
          <View style={styles.row}><Action label="Import workflow" icon="Download" disabled={!importText.trim()} onPress={() => {
            if (!library) return;
            try {
              const imported = importWorkflow(library, importText);
              const issue = catalogIssue(imported.catalog);
              if (issue) throw new Error(issue);
              edit(imported.catalog); select(imported.rootId); setImportText(""); setSharing(false); setError("");
            } catch (problem) { setError(problem instanceof Error ? problem.message : String(problem)); }
          }} /></View>
        </Section>}
        {adding && <Section title="New workflow">
          <View style={styles.stack}>
            <View style={[styles.row, { justifyContent: "flex-end" }]}><Action label="Close" icon="X" quiet onPress={() => setAdding(false)} /></View>
            <Action label="Create empty workflow" icon="Plus" onPress={() => add("empty")} />
            <Text style={styles.muted}>Or choose a workflow to duplicate:</Text>
            <WorkflowPicker workflows={library.workflows} selected={library.workflows.find(item => item.id === duplicateSource)}
              choose={setDuplicateSource} empty="No workflows to duplicate." />
            <Action label="Duplicate workflow" icon="Copy" disabled={!library.workflows.some(item => item.id === duplicateSource)}
              onPress={() => { const source = library.workflows.find(item => item.id === duplicateSource); if (source) add(source.kind, source); }} />
          </View>
        </Section>}
        {selectedWorkflow ? <>
          <FlowEditor key={selectedWorkflow.id} hostId={hostId} workspace={workspace} workflow={selectedWorkflow} catalog={library}
            edit={workflow => edit({ ...library, workflows: library.workflows.map(item => item.id === workflow.id ? workflow : item) })}
            wide={width >= 920} copy={() => add(selectedWorkflow.kind, selectedWorkflow)}
            remove={() => edit({ ...library, workflows: library.workflows.filter(item => item.id !== selectedWorkflow.id) })} />
        </> : <Section title={hiddenCount ? "All workflows are hidden" : "No workflows"}>
          <Text style={styles.body}>{hiddenCount ? "Choose Show hidden to reveal them." : "Create a workflow to get started."}</Text>
        </Section>}
      </>)}
      {tab === "Library" && library && <Library catalog={library} edit={edit} cwd={workspace?.directory} wide={width >= 800} />}
      {tab === "Settings" && library && <SettingsHub catalog={library} edit={edit} cwd={workspace?.directory}
        hostId={hostId} wide={width >= 800} projectId={workspace?.projectId} />}
      {tab === "Runs" && (newRun ? library && <RunSetup key={runFormKey} catalog={library} hostId={hostId} workspace={workspace}
        initialWorkflow={initialWorkflow} initialInput={initialRunInput} initialObjective={runObjective} initialSchedule={editingSchedule} scheduleByDefault={scheduleByDefault} unsaved={Boolean(draft)}
        scheduled={() => setNewRun(false)}
        launched={run => { setRunId(run.id); setNewRun(false); setInitialRunInput(undefined); }} cancel={() => { setNewRun(false); setInitialRunInput(undefined); }} />
        : <>
          <View style={styles.stack}>
            <Text accessibilityRole="header" style={styles.heading}>Run activity</Text>
            <Runs runId={runId} choose={setRunId} openAgent={openAgent} newRun={setup}
              rerun={input => { setInitialRunInput(input); setInitialWorkflow(input.workflowId); setEditingSchedule(undefined); setScheduleByDefault(false); setNewRun(true); }} wide={width >= 785} />
          </View>
          {library && <View style={{ borderTopWidth: 1, borderColor: colors.border, paddingTop: 20, marginTop: 8 }}>
            <Schedules catalog={library} viewRun={setRunId}
              add={() => { setup(); setScheduleByDefault(true); }}
              edit={schedule => { setEditingSchedule(schedule); setNewRun(true); }} />
          </View>}
        </>)}
    </ScrollView>
  );
}
