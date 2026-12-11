import { useRef, useState } from "react";
import { Platform, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import { useRpc, useSubscription } from "@getpaseo/plugin/client";
import { Icon, SettingsSection } from "@getpaseo/plugin/client/ui";
import { workflowNodes, type Workflow } from "../shared/builder";
import { saveCatalog, watchCatalog, type CatalogSnapshot } from "../shared/catalog";
import { makeWorkflow } from "./builder";
import { Action, Field, Toggle } from "./controls";
import { useWorkflowTheme } from "./theme";
import { workflowLabel } from "./workflow-picker";

const workflowTypes = { default: "Default", github: "GitHub PR Repair", gitlab: "GitLab MR Repair" } as const;
type WorkflowForm = { name: string } & (
  { action: "add"; kind: Workflow["kind"] } | { action: "edit"; id: string; enabled: boolean }
);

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

export function WorkflowSettings() {
  const { colors, styles, focus } = useWorkflowTheme();
  const [snapshot, setSnapshot] = useState<CatalogSnapshot>();
  const [refresh, reload] = useState(0);
  const [selected, select] = useState<string[]>([]);
  const [query, search] = useState("");
  const [form, setForm] = useState<WorkflowForm>();
  const [confirming, confirm] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const writing = useRef(false);
  const connection = useSubscription(watchCatalog, { refresh }, setSnapshot);
  const save = useRpc(saveCatalog);
  const workflows = snapshot?.values.workflows ?? [];
  const filtered = workflows.filter(item => workflowLabel(item).toLowerCase().includes(query.trim().toLowerCase()));
  const selection = workflows.filter(item => selected.includes(item.id));
  const selectionIds = new Set(selection.map(item => item.id));
  const allShown = filtered.length > 0 && filtered.every(item => selectionIds.has(item.id));
  const someShown = filtered.some(item => selectionIds.has(item.id));
  const callers = workflows.filter(item => {
    const target = workflowNodes(item).get("call")?.targetWorkflowId;
    return !selectionIds.has(item.id) && target && selectionIds.has(target);
  });
  const disconnected = connection.status === "error" || connection.status === "closed";

  const persist = async (next: Workflow[], clear = false) => {
    if (!snapshot || writing.current || disconnected) return;
    writing.current = true;
    setSaving(true);
    setError("");
    try {
      const saved = await save({ revision: snapshot.revision, values: { ...snapshot.values, workflows: next } });
      setSnapshot(current => current?.revision === snapshot.revision ? saved : current);
      if (clear) select([]);
      setForm(undefined);
      confirm(false);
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
    const name = form.name.trim();
    if (name.length < 1 || name.length > 100) {
      setError("Enter a workflow name of 1 to 100 characters.");
      return;
    }
    if (form.action === "add") {
      void persist([...workflows, makeWorkflow(snapshot.values, form.kind, name)]);
    } else if (workflows.some(item => item.id === form.id)) {
      void persist(workflows.map(item => item.id === form.id ? { ...item, name, enabled: form.enabled } : item));
    }
  };
  const changeSelection = (ids: string[]) => {
    select(ids);
    setForm(undefined);
    confirm(false);
    setError("");
  };
  const editWorkflow = (workflow: Workflow) => {
    confirm(false);
    setError("");
    setForm({ action: "edit", id: workflow.id, name: workflow.name, enabled: workflow.enabled });
  };
  const padded = { paddingHorizontal: 12, paddingVertical: 9 };
  const divider = { borderBottomWidth: 1, borderColor: colors.border };

  return <SettingsSection title="Manage workflows" info="Changes apply immediately to the saved library on this host.">
    {disconnected ? <Action label="Reload workflows" icon="RotateCcw" onPress={() => reload(value => value + 1)} />
      : !snapshot ? <Text style={styles.muted}>Loading workflows…</Text> : <View style={{ width: "100%", maxWidth: 780,
        alignSelf: "flex-start", borderColor: colors.border, borderWidth: 1, borderRadius: 12,
        backgroundColor: colors.panel, overflow: "hidden" }}>
        {form ? <View style={[styles.stack, padded]}>
          <Text style={styles.heading}>{form.action === "add" ? "New workflow" : "Edit workflow"}</Text>
          {form.action === "add" && <View style={styles.row}>
            {(Object.keys(workflowTypes) as Workflow["kind"][]).map(kind => <Action key={kind} label={workflowTypes[kind]}
              active={kind === form.kind} disabled={saving} onPress={() => setForm({ ...form, kind })} />)}
          </View>}
          <Field label="Workflow name" value={form.name} edit={name => setForm({ ...form, name })} />
          {form.action === "edit" && <Toggle label="Workflow enabled" value={form.enabled} disabled={saving}
            edit={enabled => setForm({ ...form, enabled })} />}
          <View style={styles.row}>
            <Action label={form.action === "add" ? "Create workflow" : "Save workflow"} primary disabled={saving} onPress={saveForm} />
            <Action label="Cancel" quiet disabled={saving} onPress={() => { setForm(undefined); setError(""); }} />
          </View>
        </View> : confirming && selection.length > 0 ? <View style={[styles.stack, padded]}>
          <Text style={styles.heading}>Delete workflows</Text>
          <Text style={styles.body}>Delete {selection.length} {selection.length === 1 ? "workflow" : "workflows"}? Run history is kept.</Text>
          <Text style={styles.muted} numberOfLines={3}>{selection.map(item => item.name).join(", ")}</Text>
          {callers.length > 0 && <Text style={styles.muted}>Still called by {callers.map(item => item.name).join(", ")}.</Text>}
          <View style={styles.row}>
            <Action label="Confirm delete" icon="Trash2" danger disabled={saving || callers.length > 0}
              onPress={() => void persist(workflows.filter(item => !selectionIds.has(item.id)), true)} />
            <Action label="Cancel" quiet disabled={saving} onPress={() => confirm(false)} />
          </View>
        </View> : <>
          <View style={[styles.row, padded, divider, { justifyContent: "space-between" }]}>
            <View style={[styles.row, { flex: 1, flexWrap: "nowrap", minWidth: 100 }]}>
              <Icon name="Search" size={15} color={colors.muted} />
              <TextInput accessibilityLabel="Search workflows" placeholder="Search workflows" placeholderTextColor={colors.muted}
                value={query} onChangeText={search} style={[styles.input, focus, { flex: 1, minWidth: 0 }]} autoCorrect={false} />
            </View>
            <Action label="Add workflow" icon="Plus" primary disabled={saving} onPress={() => {
              setForm({ action: "add", kind: "default", name: "" });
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
                onPress={() => confirm(true)} />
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
            </View>)}
          </ScrollView> : <Text style={[styles.muted, padded]}>{workflows.length ? "No workflows match your search." : "No saved workflows."}</Text>}
        </>}
      </View>}
    {error && <Text accessibilityLiveRegion="polite" style={[styles.body, { color: colors.danger }]}>{error}</Text>}
  </SettingsSection>;
}
