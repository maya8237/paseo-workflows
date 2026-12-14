import { useState } from "react";
import { ScrollView, Text, View } from "react-native";
import type { Workflow } from "../shared/builder";
import { Action, Field } from "./controls";
import { useWorkflowTheme } from "./theme";

export function workflowLabel(workflow: Workflow) {
  return `${workflow.name}${workflow.hidden ? " · Hidden" : ""}${workflow.enabled ? "" : " · Off"}`;
}

const workflowNames = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });
export function sortWorkflows(workflows: readonly Workflow[]): Workflow[] {
  return [...workflows].sort((a, b) => workflowNames.compare(a.name, b.name) || a.id.localeCompare(b.id));
}

export function WorkflowPicker({ workflows, selected, choose, empty, disabled, compact }: {
  workflows: readonly Workflow[];
  selected?: Workflow;
  choose: (id: string) => void;
  empty: string;
  disabled?: boolean;
  compact?: boolean;
}) {
  const { colors, styles } = useWorkflowTheme();
  const [open, setOpen] = useState(false);
  const [query, search] = useState("");
  if (!workflows.length) return <Text style={styles.muted}>{empty}</Text>;

  const filtered = sortWorkflows(workflows.filter(item => workflowLabel(item).toLowerCase().includes(query.trim().toLowerCase())));
  return <View style={{ gap: 6, minWidth: 0, alignSelf: "flex-start", maxWidth: "100%" }}>
    <Action label={selected ? compact ? `${workflowLabel(selected)}${selected.projectId ? " · Project" : ""}` : `Workflow: ${workflowLabel(selected)}` : "Choose a workflow"}
      icon={open ? "ChevronUp" : "ChevronDown"} active={open} disabled={disabled}
      onPress={() => { setOpen(value => !value); search(""); }} />
    {open && <View style={{ padding: 8, gap: 8, borderRadius: 8, borderWidth: 1,
      borderColor: colors.border, backgroundColor: colors.panel }}>
      {(workflows.length > 6 || query) &&
        <Field label="Search workflows" value={query} edit={search} />}
      {filtered.length ? <ScrollView style={{ maxHeight: 220 }} contentContainerStyle={{ gap: 4 }}
        nestedScrollEnabled keyboardShouldPersistTaps="handled">
        {filtered.map(item => <Action key={item.id} label={workflowLabel(item)}
          icon={item.hidden ? "EyeOff" : item.projectId ? "FolderGit2" : "Globe"}
          active={item.id === selected?.id} disabled={disabled} onPress={() => { choose(item.id); setOpen(false); }} />)}
      </ScrollView> : <Text style={styles.muted}>No workflows match your search.</Text>}
    </View>}
  </View>;
}
