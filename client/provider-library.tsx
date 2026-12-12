import { useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { useRpc } from "@getpaseo/plugin/client";
import { providerLibraryRead, type ProviderEntry } from "../shared/provider-library";
import { Action, Field, Section } from "./controls";
import { useWorkflowTheme } from "./theme";

export function ProviderLibrary({ kind, cwd }: { kind: ProviderEntry["kind"]; cwd?: string }) {
  const { colors, styles } = useWorkflowTheme();
  const read = useRpc(providerLibraryRead);
  const [directory, setDirectory] = useState(cwd ?? "");
  const [entries, setEntries] = useState<ProviderEntry[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [selected, select] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const request = useRef(0);
  const reload = async (path = directory) => {
    const id = ++request.current;
    setBusy(true); setError("");
    try {
      const result = await read({ cwd: path.trim() || undefined });
      if (id === request.current) { setEntries(result.entries); setWarnings(result.warnings); select(undefined); }
    } catch (problem) { if (id === request.current) { setError(String(problem)); setEntries([]); } }
    finally { if (id === request.current) setBusy(false); }
  };
  useEffect(() => {
    setDirectory(cwd ?? "");
    void reload(cwd ?? "");
    return () => { request.current++; };
  }, [read, cwd]);
  const items = entries.filter(entry => entry.kind === kind);
  const entry = items.find(item => item.id === selected);
  return <Section title={`From providers · ${kind}`}>
    <Text style={styles.body}>Definitions from Claude and Codex configuration on this Paseo host. These are managed by the provider, separately from your workflow library.</Text>
    <Text style={styles.muted}>Provider skills load through the agent’s “Include provider skills” option. Native agents and hooks follow the provider’s own rules; they are not automatically assigned to workflow steps. Discovery does not run hooks.</Text>
    <Field label="Project directory (optional)" value={directory} edit={setDirectory} placeholder="/path/to/project"
      hint="Leave blank for user definitions. Enter a directory and Reload to include inherited project definitions." />
    <View style={styles.row}><Action label={busy ? "Reloading…" : "Reload providers"} icon="RefreshCw" disabled={busy} onPress={() => void reload()} /></View>
    {error && <Text accessibilityLiveRegion="polite" style={[styles.body, { color: colors.danger }]}>{error}</Text>}
    {warnings.map(warning => <Text key={warning} style={styles.muted}>{warning}</Text>)}
    {!busy && !error && !items.length && <Text style={styles.muted}>No provider {kind} found in the supported configuration locations.</Text>}
    <View style={styles.row}>{items.map(item => <Action key={item.id} label={`${item.name} · ${item.provider} · ${item.scope}`}
      active={selected === item.id} onPress={() => select(item.id)} />)}</View>
    {entry && <View style={styles.stack}>
      <Text style={styles.heading}>{entry.name}</Text>
      <Text selectable style={styles.muted}>{entry.provider} · {entry.scope} · {entry.source}</Text>
      {Boolean(entry.description) && <Text style={styles.body}>{entry.description}</Text>}
      <Text selectable style={styles.body}>{entry.details || "No instructions provided."}</Text>
      {entry.details.length >= 16000 && <Text style={styles.muted}>Preview limited to 16,000 characters. Open the source file for the complete definition.</Text>}
    </View>}
    <Text style={styles.muted}>This lists standard configuration files, not a complete live provider inventory. Bundled or dynamically loaded definitions may be absent. Reload rereads files; it does not restart existing agent sessions.</Text>
  </Section>;
}
