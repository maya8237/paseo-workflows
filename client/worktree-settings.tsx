import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import { useSettings } from "@getpaseo/plugin/client";
import { SettingsSection } from "@getpaseo/plugin/client/ui";
import { worktreeSettings } from "../shared/worktrees";
import { Action, Field } from "./controls";
import { ProjectChoices, useSelectedProject } from "./projects";
import { useWorkflowTheme } from "./theme";

export function WorktreeSettings({ hostId, mode = "all", selectedProjectId }: {
  hostId: string; mode?: "all" | "global" | "project"; selectedProjectId?: string;
}) {
  const settings = useSettings(worktreeSettings);
  const { styles, colors } = useWorkflowTheme();
  const [localProjectId, selectProject] = useState("");
  const projectId = mode === "project" ? selectedProjectId ?? "" : localProjectId;
  const [globalDirectory, setGlobalDirectory] = useState("");
  const [projectDirectory, setProjectDirectory] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const project = useSelectedProject(hostId, projectId);
  const ready = settings.status === "ready" ? settings : undefined;
  const configuredGlobal = ready?.values.globalDirectory ?? "";
  const configuredProject = ready?.values.projects.find(item => item.projectId === projectId)?.directory ?? "";
  const changedGlobal = globalDirectory.trim() !== configuredGlobal;
  const changedProject = Boolean(projectId) && projectDirectory.trim() !== configuredProject;
  const changed = mode === "project" ? changedProject : mode === "global" ? changedGlobal : changedGlobal || changedProject;
  useEffect(() => { if (ready) setGlobalDirectory(ready.values.globalDirectory); }, [ready?.revision]);
  useEffect(() => { setProjectDirectory(configuredProject); }, [projectId, configuredProject]);
  const save = async () => {
    if (!ready || saving || !changed) return;
    setError("");
    const global = globalDirectory.trim();
    const project = projectDirectory.trim();
    const absolute = (path: string) => /^(?:\/|[A-Za-z]:[\\/]|\\\\)/.test(path);
    if ((mode !== "project" && global && !absolute(global)) || (mode !== "global" && project && !absolute(project))) {
      setError("Enter absolute folder paths on the Paseo host."); return;
    }
    setSaving(true);
    try {
      const projects = mode === "global" ? ready.values.projects : projectId ? [...ready.values.projects.filter(item => item.projectId !== projectId),
        ...(project ? [{ projectId, directory: project }] : [])] : ready.values.projects;
      if (!await ready.save({ globalDirectory: mode === "project" ? ready.values.globalDirectory : global, projects }, ready.revision)) {
        setError("Could not save worktree folders. Reload settings and try again.");
      }
    } finally { setSaving(false); }
  };
  return <SettingsSection title={mode === "project" ? "Worktree folder for this project" : "Worktree folders"}
    info={mode === "project" ? "This project's folder overrides the global folder for new runs."
      : "Choose where new Git worktrees are created. An empty global folder uses Paseo’s plugin data directory."}>
    {ready ? <View style={styles.stack}>
      {mode !== "project" && <Field label="Global worktrees folder" value={globalDirectory} edit={setGlobalDirectory}
        placeholder="/path/to/worktrees" hint="Absolute path on the Paseo host. New runs create a separate folder here." />}
      {mode === "all" && <><Text style={styles.heading}>Per-project folder</Text>
        <ProjectChoices hostId={hostId} value={projectId} choose={selectProject} /></>}
      {mode !== "global" && projectId && <>
        <Field label="Folder for selected project" value={projectDirectory} edit={setProjectDirectory}
          placeholder="/path/to/repo/.worktrees" hint="Leave empty to use the global folder." />
        {project?.rootPath && <View style={styles.row}><Action label="Use this project's .worktrees" icon="FolderGit2" quiet
          onPress={() => setProjectDirectory(`${project.rootPath.replace(/[\\/]$/, "")}${project.rootPath.includes("\\") ? "\\" : "/"}.worktrees`)} /></View>}
      </>}
      <View style={styles.row}>
        <Action label={saving ? "Saving…" : mode === "project" ? "Save project folder" : "Save global folder"} icon="Save" primary
          disabled={saving || !changed} onPress={() => void save()} />
        {mode !== "project" && Boolean(configuredGlobal || globalDirectory) && <Action label="Use default folder" icon="RotateCcw" quiet
          disabled={saving || !globalDirectory} onPress={() => setGlobalDirectory("")} />}
        {mode !== "global" && Boolean(projectId && (configuredProject || projectDirectory)) && <Action label="Use global folder" icon="RotateCcw" quiet
          disabled={saving || !projectDirectory} onPress={() => setProjectDirectory("")} />}
      </View>
      {changed && <Text style={styles.muted}>Save to apply this folder change to new runs.</Text>}
    </View> : <Text style={styles.muted}>Loading worktree folders…</Text>}
    {(error || settings.saveError) && <Text accessibilityLiveRegion="polite" style={[styles.body, { color: colors.danger }]}>{error || settings.saveError}</Text>}
  </SettingsSection>;
}
