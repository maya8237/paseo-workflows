import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import { usePaseo } from "@getpaseo/plugin/client";
import { SettingsSelect } from "@getpaseo/plugin/client/ui";
import type { AgentConfig, Skill } from "../shared/builder";
import { Action, Checklist, Field, Toggle } from "./controls";
import { useWorkflowTheme } from "./theme";

type Provider = Awaited<ReturnType<ReturnType<typeof usePaseo>["providers"]["snapshot"]>>["entries"][number];
type Option = { value: string; label: string };

function keepChoice(options: Option[], value: string, label = value) {
  return value && !options.some(item => item.value === value) ? [...options, { value, label }] : options;
}

export function AgentFields({ value, edit, skills, cwd }: {
  value: AgentConfig; edit: (config: AgentConfig) => void; skills: Skill[]; cwd?: string;
}) {
  const { colors, styles } = useWorkflowTheme();
  const paseo = usePaseo();
  const [providers, setProviders] = useState<Provider[]>([]);
  const [problem, setProblem] = useState("");
  const [loading, setLoading] = useState(true);
  const [advanced, setAdvanced] = useState(false);
  const [revision, retry] = useState(0);
  useEffect(() => {
    let active = true;
    setLoading(true);
    setProblem("");
    const update = (entries: Provider[]) => { if (active) setProviders(entries.filter(item => item.enabled)); };
    const unsubscribe = paseo.providers.subscribe(snapshot => {
      if (!snapshot.cwd || snapshot.cwd === cwd) update(snapshot.entries);
    });
    void paseo.providers.waitForReady({ cwd, timeoutMs: 12_000 }).then(
      snapshot => update(snapshot.entries), () => { if (active) setProblem("Could not load Paseo’s provider catalog."); },
    ).finally(() => { if (active) setLoading(false); });
    return () => { active = false; unsubscribe(); };
  }, [paseo, cwd, revision]);

  const slash = value.provider.indexOf("/");
  const providerId = slash < 0 ? value.provider : value.provider.slice(0, slash);
  const modelId = slash < 0 ? "" : value.provider.slice(slash + 1);
  const provider = providers.find(item => item.provider === providerId);
  const providerOptions = keepChoice(providers.map(item => ({
    value: item.provider, label: item.label ?? item.provider,
  })), providerId);
  const models = (provider?.models ?? []).filter(model => model.isSelectable !== false).map(model => ({
    value: model.id.startsWith(`${providerId}/`) ? model.id.slice(providerId.length + 1) : model.id,
    label: model.label,
  }));
  const mode = provider?.modes?.find(item => item.id === value.mode);
  const modes = (provider?.modes ?? []).map(item => ({ value: item.id, label: item.label }));
  const modeOptions = providerId === "codex" ? keepChoice(modes, "read-only", "Read-only") : modes;

  return <View style={styles.stack}>
    <View style={{ gap: 4, borderWidth: 1, borderColor: colors.border, borderRadius: 10, padding: 8 }}>
      <Text style={[styles.caption, { paddingHorizontal: 8, paddingTop: 6 }]}>PROVIDER SETTINGS</Text>
      {loading && <Text style={styles.muted}>Loading installed providers…</Text>}
      {problem && <View style={styles.row}>
        <Text style={styles.muted}>{problem}</Text>
        <Action label="Retry" quiet onPress={() => retry(count => count + 1)} />
      </View>}
      <SettingsSelect label="Provider" value={providerId} disabled={!providerOptions.length}
        options={providerOptions} onValueChange={id => edit({ ...value, provider: id, mode: "" })}
        hint={provider?.status === "error" || provider?.status === "unavailable"
          ? "This provider is currently unavailable on the Paseo host." : "Use a provider configured on this Paseo host."} />
      <SettingsSelect label="Model" value={modelId}
        options={[{ value: "", label: "Provider default" }, ...keepChoice(models, modelId)]}
        disabled={!models.length && !modelId}
        onValueChange={model => edit({ ...value, provider: model ? `${providerId}/${model}` : providerId })} />
      <SettingsSelect label="Mode" value={value.mode}
        options={[{ value: "", label: "Provider default" }, ...keepChoice(modeOptions, value.mode)]}
        disabled={!modeOptions.length && !value.mode}
        onValueChange={modeId => edit({ ...value, mode: modeId })}
        hint={providerId === "codex" && value.mode === "read-only"
          ? "Uses the Codex read-only sandbox." : mode?.description ?? "Controls how the agent can use tools and edit files."} />
    </View>
    <Field label="Agent instructions" value={value.instructions} edit={instructions => edit({ ...value, instructions })} multiline
      hint="Extra instructions the agent receives alongside the workflow’s task."
      placeholder="Example: Review for regressions and check whether changed behavior has test coverage." />
    <View style={{ gap: 7, borderTopWidth: 1, borderColor: colors.border, paddingTop: 12 }}>
      <Text style={styles.heading}>Skills</Text>
      <Toggle label="Include all provider skills" value={value.includeProviderSkills ?? false}
        edit={includeProviderSkills => edit({ ...value, includeProviderSkills })} />
      <Text style={styles.muted}>Discover the selected provider’s skills when this agent starts.</Text>
      <Text style={styles.caption}>LIBRARY SKILLS</Text>
      <Checklist items={skills} selected={value.skills} empty="No skills yet. Create one under Library → Skills."
        change={id => edit({ ...value, skills: value.skills.includes(id)
          ? value.skills.filter(skill => skill !== id) : [...value.skills, id] })} />
    </View>
    <View style={{ gap: 10, borderTopWidth: 1, borderColor: colors.border, paddingTop: 8 }}>
      <View style={styles.row}>
        <Action label="Advanced" icon={advanced ? "ChevronDown" : "ChevronRight"} quiet active={advanced}
          onPress={() => setAdvanced(value => !value)} />
      </View>
      {advanced && <>
        <Field label="Custom provider or model" value={value.provider}
          hint="Use the provider key and model ID from your Paseo host if the catalog is missing your option."
          placeholder="provider/model-id" edit={provider => edit({ ...value, provider })} />
        <Field label="Custom mode ID" value={value.mode} edit={mode => edit({ ...value, mode })}
          hint="Use the mode key from your provider. Leave blank to use its default." />
      </>}
    </View>
  </View>;
}
