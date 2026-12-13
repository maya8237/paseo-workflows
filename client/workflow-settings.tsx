import { useRef, useState } from "react";
import { Platform, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { useRpc, useSettings, useSubscription } from "@getpaseo/plugin/client";
import { Icon, SettingsSection } from "@getpaseo/plugin/client/ui";
import { catalogIssue, workflowNodes, type Workflow } from "../shared/builder";
import { catalogVersions, restoreCatalogVersion, saveCatalog, watchCatalog, type CatalogSnapshot } from "../shared/catalog";
import { FlowEditor, makeWorkflow } from "./builder";
import { Action, Field } from "./controls";
import { useWorkflowTheme } from "./theme";
import { sortWorkflows, workflowLabel, WorkflowPicker } from "./workflow-picker";
import { integrationSettings } from "../shared/integrations";
import { integrationDefaultVisible } from "../shared/integration-defaults";
import { useIntegrationCredentials } from "./integrations";

type WorkflowForm = { action: "add"; sourceId?: string; name: string }
  | { action: "edit"; revision: string; workflow: Workflow; dirty: boolean };

function SelectionBox({ label, checked, disabled, change }: {
  label: string; checked: boolean | "mixed"; disabled?: boolean; change: () => void;
}) {
  const { colors, focus } = useWorkflowTheme();
  const keyboard = Platform.select({ web: {
    tabIndex: disabled ? -1 as const : 0 as const,
    onKeyDown: (event: { key?: string; preventDefault: () => void }) => {
      if (event.key !== " ") return;
      event.preventDefault();
      if (!disabled) change();
    },
  } });
  return <Pressable {...keyboard} accessibilityRole="checkbox" accessibilityLabel={label}
    accessibilityState={{ checked, disabled }} aria-checked={checked} disabled={disabled} onPress={change}
    style={[focus, { width: 34, height: 36, alignItems: "center", justifyContent: "center", borderRadius: 6 }]}>
    <View style={{ width: 16, height: 16, borderWidth: 1, borderRadius: 4, alignItems: "center", justifyContent: "center",
      borderColor: checked ? colors.accent : colors.control, backgroundColor: checked ? colors.accentSoft : colors.background }}>
      {checked && <Icon name={checked === "mixed" ? "Minus" : "Check"} size={12} color={colors.text} />}
    </View>
  </Pressable>;
}

export function WorkflowSettings({ hostId }: { hostId: string }) {
  const { colors, styles, focus } = useWorkflowTheme();
  const [snapshot, setSnapshot] = useState<CatalogSnapshot>();
  const [refresh, reload] = useState(0);
  const [width, setWidth] = useState(0);
  const [selected, select] = useState<string[]>([]);
  const [query, search] = useState("");
  const [form, setForm] = useState<WorkflowForm>();
  const [deleteIds, confirmDelete] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const writing = useRef(false);
  const connection = useSubscription(watchCatalog, { refresh }, setSnapshot);
  const save = useRpc(saveCatalog);
  const loadVersions = useRpc(catalogVersions);
  const restoreVersion = useRpc(restoreCatalogVersion);
  const [versions, setVersions] = useState<Awaited<ReturnType<typeof loadVersions>>["versions"]>([]);
  const [showVersions, setShowVersions] = useState(false);
  const [restoreCandidate, confirmRestore] = useState<string>();
  const historyRequest = useRef(0);
  const integrations = useSettings(integrationSettings);
  const { credentials } = useIntegrationCredentials();
  const workflows = snapshot?.values.workflows ?? [];
  const visible = workflows.filter(item => integrationDefaultVisible(item,
    integrations.status === "ready" ? integrations.values : undefined, credentials));
  const filtered = sortWorkflows(visible.filter(item => workflowLabel(item).toLowerCase().includes(query.trim().toLowerCase())));
  const selection = visible.filter(item => selected.includes(item.id));
  const selectionIds = new Set(selection.map(item => item.id));
  const allShown = filtered.length > 0 && filtered.every(item => selectionIds.has(item.id));
  const someShown = filtered.some(item => selectionIds.has(item.id));
  const callersFor = (ids: Set<string>) => workflows.filter(item => !ids.has(item.id)
    && workflowNodes(item).ordered.some(call => call.stage === "call"
      && [call.targetWorkflowId, ...Object.values(call.routes ?? {})].some(target => target && ids.has(target))));
  const callers = callersFor(selectionIds);
  const deleting = workflows.filter(item => deleteIds.includes(item.id));
  const deletingIds = new Set(deleting.map(item => item.id));
  const deleteCallers = callersFor(deletingIds);
  const disconnected = connection.status === "error" || connection.status === "closed";

  const persist = async (next: Workflow[], previousRevision?: string) => {
    if (!snapshot || writing.current || disconnected) return;
    const revision = previousRevision ?? snapshot.revision;
    const values = { ...snapshot.values, workflows: next };
    const issue = catalogIssue(values);
    if (issue) { setError(issue); return; }
    writing.current = true;
    setSaving(true);
    setError("");
    try {
      const saved = await save({ revision, values });
      setSnapshot(current => current?.revision === revision ? saved : current);
      select(ids => ids.filter(id => next.some(item => item.id === id)));
      setForm(undefined);
      confirmDelete([]);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem));
    } finally {
      writing.current = false;
      setSaving(false);
    }
  };
  const setVisibility = (hidden: boolean, ids = selectionIds) => void persist(workflows.map(item =>
    ids.has(item.id) ? { ...item, hidden } : item));
  const saveForm = () => {
    if (!form || !snapshot) return;
    if (form.action === "edit") {
      void persist(workflows.map(item => item.id === form.workflow.id ? form.workflow : item), form.revision);
      return;
    }
    const name = form.name.trim();
    if (name.length < 1 || name.length > 100) {
      setError("Enter a workflow name of 1 to 100 characters.");
      return;
    }
    const source = workflows.find(item => item.id === form.sourceId);
    void persist([...workflows, makeWorkflow(snapshot.values, source?.kind ?? "empty", name, source)]);
  };
  const showHistory = async () => {
    if (form?.action !== "edit") return;
    const id = form.workflow.id;
    const request = ++historyRequest.current;
    setError("");
    try {
      const result = await loadVersions({ workflowId: id });
      if (request !== historyRequest.current || form?.action !== "edit" || form.workflow.id !== id) return;
      setVersions(result.versions);
      setShowVersions(true);
    } catch (problem) { setError(problem instanceof Error ? problem.message : String(problem)); }
  };
  const restore = async (version: string) => {
    if (!snapshot || form?.action !== "edit" || writing.current) return;
    writing.current = true; setSaving(true); setError("");
    try {
      const saved = await restoreVersion({ revision: snapshot.revision, version, workflowId: form.workflow.id });
      setSnapshot(saved); setForm(undefined); setShowVersions(false);
    } catch (problem) { setError(problem instanceof Error ? problem.message : String(problem)); }
    finally { writing.current = false; setSaving(false); }
  };
  const changeSelection = (ids: string[]) => {
    select(ids);
    setForm(undefined);
    confirmDelete([]);
    setError("");
  };
  const editWorkflow = (workflow: Workflow) => {
    if (!snapshot) return;
    confirmDelete([]);
    setError("");
    historyRequest.current++;
    setVersions([]);
    confirmRestore(undefined);
    setShowVersions(false);
    setForm({ action: "edit", revision: snapshot.revision, workflow, dirty: false });
  };
  const padded = { paddingHorizontal: 12, paddingVertical: 9 };
  const divider = { borderBottomWidth: 1, borderColor: colors.border };

  return <SettingsSection title="Manage workflows" info="Hide, unhide, and delete take effect immediately. Use Save workflow to apply edits.">
    {disconnected ? <Action label="Reload workflows" icon="RotateCcw" onPress={() => reload(value => value + 1)} />
      : !snapshot ? <Text style={styles.muted}>Loading workflows…</Text> : <View
        onLayout={event => setWidth(event.nativeEvent.layout.width)} style={{ width: "100%", maxWidth: form?.action === "edit" ? undefined : 780,
        alignSelf: "flex-start", borderColor: colors.border, borderWidth: 1, borderRadius: 12,
        backgroundColor: colors.panel, overflow: "hidden" }}>
        {form?.action === "edit" ? <View style={[styles.stack, padded]}>
          <View style={[styles.row, { justifyContent: "space-between" }]}>
            <Action label={form.dirty ? "Discard edits" : "Back to workflows"} icon="ArrowLeft" quiet disabled={saving}
              onPress={() => { setForm(undefined); setError(""); }} />
            <Action label="Save workflow" primary disabled={saving || !form.dirty} onPress={saveForm} />
          </View>
          {!showVersions ? <Action label="Version history" icon="History" quiet disabled={saving} onPress={() => void showHistory()} />
            : <View style={[styles.stack, { borderWidth: 1, borderColor: colors.border, borderRadius: 8, padding: 10 }]}>
              <View style={[styles.row, { justifyContent: "space-between" }]}>
                <Text style={styles.heading}>Version history</Text>
                <Action label="Close" quiet onPress={() => setShowVersions(false)} />
              </View>
              {versions.length ? versions.map(item => <View key={item.revision} style={[styles.row, { justifyContent: "space-between" }]}>
                <Text style={styles.muted}>{new Date(item.savedAt).toLocaleString()} · {item.workflow?.name ?? "Workflow deleted"}</Text>
                <Action label="Restore" icon="RotateCcw" quiet disabled={saving || !item.workflow}
                  onPress={() => confirmRestore(item.revision)} />
              </View>) : <Text style={styles.muted}>No earlier versions yet. Saved edits appear here.</Text>}
              {restoreCandidate && <View style={styles.row}>
                <Text style={styles.muted}>Restore this version and replace the current draft?</Text>
                <Action label="Confirm restore" primary disabled={saving} onPress={() => void restore(restoreCandidate)} />
                <Action label="Cancel" quiet disabled={saving} onPress={() => confirmRestore(undefined)} />
              </View>}
            </View>}
          {error && <Text accessibilityLiveRegion="polite" style={[styles.body, { color: colors.danger }]}>{error}</Text>}
          <FlowEditor key={form.workflow.id} hostId={hostId} workflow={form.workflow} catalog={snapshot.values} wide={width >= 920}
            edit={workflow => { if (!writing.current) setForm({ ...form, workflow, dirty: true }); }} />
        </View> : form?.action === "add" ? <View style={[styles.stack, padded]}>
          <Text style={styles.heading}>New workflow</Text>
          <View style={styles.row}>
            <Action label="Empty" active={!form.sourceId} disabled={saving} onPress={() => setForm({ ...form, sourceId: undefined })} />
            <Action label="Duplicate existing" active={Boolean(form.sourceId)} disabled={saving}
              onPress={() => setForm({ ...form, sourceId: workflows[0]?.id })} />
          </View>
          {form.sourceId && <WorkflowPicker workflows={workflows} selected={workflows.find(item => item.id === form.sourceId)}
            choose={sourceId => setForm({ ...form, sourceId })} empty="No workflows to duplicate." />}
          <Text style={styles.muted}>{form.sourceId ? "Copy its steps and settings into a new workflow." : "Start with no steps and build your own workflow."}</Text>
          <Field label="Workflow name" value={form.name} edit={name => setForm({ ...form, name })} />
          <View style={styles.row}>
            <Action label="Create workflow" primary disabled={saving} onPress={saveForm} />
            <Action label="Cancel" quiet disabled={saving} onPress={() => { setForm(undefined); setError(""); }} />
          </View>
        </View> : deleting.length > 0 ? <View style={[styles.stack, padded]}>
          <Text style={styles.heading}>{deleting.length === 1 ? "Delete workflow" : "Delete workflows"}</Text>
          <Text style={styles.body}>Delete {deleting.length} {deleting.length === 1 ? "workflow" : "workflows"}? Run history is kept.</Text>
          <Text style={styles.muted} numberOfLines={3}>{deleting.map(item => item.name).join(", ")}</Text>
          {deleteCallers.length > 0 && <Text style={styles.muted}>Still called by {deleteCallers.map(item => item.name).join(", ")}.</Text>}
          <View style={styles.row}>
            <Action label="Confirm delete" icon="Trash2" danger disabled={saving || deleteCallers.length > 0}
              onPress={() => void persist(workflows.filter(item => !deletingIds.has(item.id)))} />
            <Action label="Cancel" quiet disabled={saving} onPress={() => confirmDelete([])} />
          </View>
        </View> : <>
          <View style={[styles.row, padded, divider, { justifyContent: "space-between" }]}>
            <View style={[styles.row, { flex: 1, flexWrap: "nowrap", minWidth: 100 }]}>
              <Icon name="Search" size={15} color={colors.muted} />
              <TextInput accessibilityLabel="Search workflows" placeholder="Search workflows" placeholderTextColor={colors.muted}
                value={query} onChangeText={search} style={[styles.input, focus, { flex: 1, minWidth: 0 }]} autoCorrect={false} />
            </View>
            <Action label="Add workflow" icon="Plus" primary disabled={saving} onPress={() => {
              setForm({ action: "add", name: "" });
              setError("");
            }} />
          </View>
          <View style={[styles.row, divider, { paddingHorizontal: 6, gap: 4, backgroundColor: colors.field }]}>
            <SelectionBox label="Select all shown" checked={allShown || (someShown ? "mixed" : false)}
              disabled={saving || !filtered.length} change={() => {
                const shown = new Set(filtered.map(item => item.id));
                changeSelection(allShown ? selected.filter(id => !shown.has(id)) : [...new Set([...selected, ...shown])]);
              }} />
            <Text style={styles.caption}>{selection.length ? `${selection.length} selected` : `${filtered.length} workflows`}</Text>
            {selection.length > 0 && <Action label="Clear selection" quiet disabled={saving} onPress={() => changeSelection([])} />}
          </View>
          {selection.length > 0 && <View style={[padded, divider, { gap: 5 }]}>
            <View style={styles.row}>
              <Action label="Hide selected" icon="EyeOff" disabled={saving || !selection.some(item => !item.hidden)}
                onPress={() => setVisibility(true)} />
              <Action label="Unhide selected" icon="Eye" disabled={saving || !selection.some(item => item.hidden)}
                onPress={() => setVisibility(false)} />
              <Action label="Delete selected" icon="Trash2" quiet danger disabled={saving || callers.length > 0}
                onPress={() => confirmDelete(selection.map(item => item.id))} />
            </View>
            {callers.length > 0 && <Text style={styles.muted}>Called by {callers.map(item => item.name).join(", ")}.
              Remove those references or include the callers in the selection before deleting.</Text>}
          </View>}
          {filtered.length > 0 ? <ScrollView style={{ maxHeight: 320 }} nestedScrollEnabled keyboardShouldPersistTaps="handled">
            {filtered.map((item, index) => <View key={item.id} style={[styles.row, index < filtered.length - 1 && divider,
              { paddingHorizontal: 6, paddingVertical: 5, flexWrap: "nowrap", gap: 4, minHeight: 53,
                backgroundColor: selectionIds.has(item.id) ? colors.accentSoft : colors.panel }]}>
              <SelectionBox label={workflowLabel(item)} checked={selectionIds.has(item.id)} disabled={saving}
                change={() => changeSelection(selectionIds.has(item.id)
                  ? selected.filter(id => id !== item.id) : [...selected, item.id])} />
              <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                <Text style={[styles.body, { fontWeight: "600" }]} numberOfLines={1}>{item.name}</Text>
                <Text style={styles.muted} numberOfLines={1}>{item.projectId ? "Project" : "Global"}
                  {item.hidden && " · Hidden"}{!item.enabled && " · Off"}</Text>
              </View>
              <Action label={item.hidden ? "Unhide" : "Hide"} accessibilityLabel={`${item.hidden ? "Unhide" : "Hide"} ${item.name}`}
                icon={item.hidden ? "Eye" : "EyeOff"} quiet disabled={saving}
                onPress={() => setVisibility(!item.hidden, new Set([item.id]))} />
              <Action label="Edit" accessibilityLabel={`Edit ${item.name}`} icon="Pencil" quiet disabled={saving}
                onPress={() => editWorkflow(item)} />
              <Action label="Delete" accessibilityLabel={`Delete ${item.name}`} icon="Trash2" quiet danger disabled={saving}
                onPress={() => confirmDelete([item.id])} />
            </View>)}
          </ScrollView> : <Text style={[styles.muted, padded]}>{workflows.length ? "No workflows match your search." : "No saved workflows."}</Text>}
        </>}
      </View>}
    {error && form?.action !== "edit" && <Text accessibilityLiveRegion="polite" style={[styles.body, { color: colors.danger }]}>{error}</Text>}
  </SettingsSection>;
}
