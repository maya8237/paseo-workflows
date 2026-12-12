import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import { useRpc, useSettings } from "@getpaseo/plugin/client";
import { schedulesRead, schedulesSave, schedulesDelete, schedulesSetEnabled, type Schedule, type ScheduleDraft } from "../shared/schedules";
import type { Catalog } from "../shared/builder";
import { WorkflowInputs } from "./workflow-inputs";
import { workflowChain } from "../shared/builder";
import { Action, Field, Section } from "./controls";
import { ProjectChoices } from "./projects";
import { useWorkflowTheme } from "./theme";
import { WorkflowPicker } from "./workflow-picker";
import { integrationSettings } from "../shared/integrations";
import { integrationDefaultVisible } from "../shared/integration-defaults";
import { useIntegrationCredentials } from "./integrations";

const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const allDays = weekdays.map((_, index) => index);
const dateTime = (value?: number) => value ? new Date(value).toLocaleString() : "Not run yet";
const nextTime = (value?: number) => value ? new Date(value).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "Not scheduled";
const localZone = () => {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"; } catch { return "UTC"; }
};
const dateInZone = (date: Date, timeZone: string) => {
  try {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(date);
    const part = (type: string) => parts.find(item => item.type === type)?.value ?? "00";
    return `${part("year")}-${part("month")}-${part("day")}`;
  } catch { return date.toISOString().slice(0, 10); }
};
const isPastOnce = (date: string, time: string, timeZone: string) => {
  const now = new Date();
  const today = dateInZone(now, timeZone);
  if (date !== today) return date < today;
  try {
    const parts = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
    const currentTime = `${parts.find(item => item.type === "hour")?.value ?? "00"}:${parts.find(item => item.type === "minute")?.value ?? "00"}`;
    return time <= currentTime;
  } catch { return time <= now.toTimeString().slice(0, 5); }
};
const validDate = (date: string) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const [year, month, day] = date.split("-").map(Number);
  const value = new Date(Date.UTC(year, month - 1, day));
  return value.getUTCFullYear() === year && value.getUTCMonth() === month - 1 && value.getUTCDate() === day;
};
const validTime = (time: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(time);
const localDate = (timeZone: string) => dateInZone(new Date(Date.now() + 86_400_000), timeZone);

export function Schedules({ catalog, hostId, viewRun }: { catalog: Catalog; hostId: string; viewRun?: (id: string) => void }) {
  const { colors, styles } = useWorkflowTheme();
  const read = useRpc(schedulesRead); const write = useRpc(schedulesSave);
  const integrations = useSettings(integrationSettings);
  const { credentials } = useIntegrationCredentials();
  const remove = useRpc(schedulesDelete); const enable = useRpc(schedulesSetEnabled);
  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [loading, setLoading] = useState(true); const [error, setError] = useState("");
  const [editing, setEditing] = useState<ScheduleDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const reload = async () => { try { const result = await read({}); setSchedules(result.schedules); setError(""); }
    catch (problem) { setError(problem instanceof Error ? problem.message : String(problem)); } finally { setLoading(false); } };
  useEffect(() => { void reload(); }, [read]);
  const pendingOnce = schedules.some(schedule => schedule.cadence.kind === "once" &&
    (schedule.enabled || schedule.lastRunPhase === "running"));
  useEffect(() => {
    if (!pendingOnce) return;
    const timer = setInterval(() => {
      void read({}).then(result => { setSchedules(result.schedules); setError(""); })
        .catch(problem => setError(problem instanceof Error ? problem.message : String(problem)));
    }, 15_000);
    return () => clearInterval(timer);
  }, [pendingOnce, read]);
  const begin = (schedule?: Schedule) => setEditing(schedule ? {
    id: schedule.id, name: schedule.name, workflowId: schedule.workflowId, target: schedule.target,
    objective: schedule.objective, parameters: schedule.parameters, checkoutMode: schedule.checkoutMode,
    cadence: schedule.cadence,
  } : { name: "", workflowId: "", target: { kind: "project", projectId: "" }, objective: "",
    checkoutMode: "worktree", cadence: { kind: "daily", localTime: "09:00", timeZone: localZone() } });
  const update = (patch: Partial<ScheduleDraft>) => setEditing(value => value ? { ...value, ...patch } : value);
  const updateCadence = (patch: { localTime?: string; timeZone?: string }) => {
    if (!editing) return;
    update({ cadence: { ...editing.cadence, ...patch } });
  };
  const updateOnceDate = (localDate: string) => {
    if (editing?.cadence.kind === "once") update({ cadence: { ...editing.cadence, localDate } });
  };
  const save = async () => {
    if (!editing || busy) return;
    setBusy(true); setError("");
    try { const result = await write({ schedule: editing }); setSchedules(result.schedules); setEditing(null); }
    catch (problem) { setError(problem instanceof Error ? problem.message : String(problem)); }
    finally { setBusy(false); }
  };
  const toggle = async (schedule: Schedule) => { setBusy(true); setError(""); try {
    setSchedules((await enable({ scheduleId: schedule.id, enabled: !schedule.enabled })).schedules);
  } catch (problem) { setError(problem instanceof Error ? problem.message : String(problem)); } finally { setBusy(false); } };
  const erase = async (schedule: Schedule) => { setBusy(true); setError(""); try {
    setSchedules((await remove({ scheduleId: schedule.id })).schedules);
  } catch (problem) { setError(problem instanceof Error ? problem.message : String(problem)); } finally { setBusy(false); } };
  const visibleWorkflows = catalog.workflows.filter(item => integrationDefaultVisible(item,
    integrations.status === "ready" ? integrations.values : undefined, credentials));
  const workflow = editing && visibleWorkflows.find(item => item.id === editing.workflowId);
  const project = editing?.target.kind === "project" ? editing.target.projectId : "";
  const chooseProject = (projectId: string) => editing && update({ target: { kind: "project", projectId } });
  const unavailable = Boolean(editing?.workflowId && !workflow);
  const selectedDays = editing?.cadence.kind === "weekly" ? editing.cadence.weekdays
    : editing?.cadence.kind === "daily" ? editing.cadence.weekdays ?? allDays : allDays;
  const toggleDay = (index: number) => {
    if (!editing || (editing.cadence.kind !== "daily" && editing.cadence.kind !== "weekly")) return;
    const days = selectedDays.includes(index) ? selectedDays.filter(value => value !== index) : [...selectedDays, index].sort();
    update({ cadence: { ...editing.cadence, weekdays: days } });
  };
  const onceDateError = editing?.cadence.kind !== "once" ? ""
    : !validDate(editing.cadence.localDate) ? "Enter a valid date as YYYY-MM-DD."
      : !validTime(editing.cadence.localTime) ? "Enter a valid time as HH:MM."
        : isPastOnce(editing.cadence.localDate, editing.cadence.localTime, editing.cadence.timeZone)
          ? "Choose a future date and time." : "";
  const onceDateIssue = onceDateError || "Enter the calendar date in the selected time zone.";

  return <View style={[styles.stack, { width: "100%", maxWidth: 900, alignSelf: "center" }]}>
    <View style={[styles.row, { justifyContent: "space-between" }]}>
      <Text style={styles.muted}>Run a workflow on a repeating or one-time schedule.</Text>
      {!editing && <Action label="Create schedule" icon="Plus" primary onPress={() => begin()} />}
    </View>
    {error && <Text accessibilityLiveRegion="polite" style={[styles.body, { color: colors.danger }]}>{error}</Text>}
    {editing && <View style={styles.stack}>
      <Section title={editing.id ? "Edit schedule" : "New schedule"}>
        <Field label="Schedule name" placeholder="e.g. Morning issue triage" value={editing.name} edit={name => update({ name })} />
        <Text style={[styles.body, { fontWeight: "600" }]}>Workflow</Text>
        {unavailable && <Text style={[styles.body, { color: colors.danger }]}>This workflow is no longer available. Choose a replacement or delete this schedule.</Text>}
        {workflow && !workflow.enabled && <Text style={[styles.body, { color: colors.danger }]}>This workflow is turned off. Enable it in the Editor before scheduling it.</Text>}
        <WorkflowPicker workflows={visibleWorkflows.filter(item => !item.hidden || item.id === editing.workflowId)}
          selected={workflow ?? undefined} choose={workflowId => update({ workflowId })} empty="No workflows are available. Create one in the Editor first." />
        <Text style={[styles.body, { fontWeight: "600" }]}>Run location</Text>
        <View style={styles.row}>
          <Action label="Paseo project" icon="FolderGit2" active={editing.target.kind === "project"}
            onPress={() => update({ target: { kind: "project", projectId: project } })} />
          <Action label="Directory" icon="Folder" active={editing.target.kind === "directory"}
            onPress={() => update({ target: { kind: "directory", path: editing.target.kind === "directory" ? editing.target.path : "" } })} />
        </View>
        {editing.target.kind === "project" ? <ProjectChoices hostId={hostId} value={editing.target.projectId} choose={chooseProject} />
          : <Field label="Directory path" placeholder="/path/to/project" hint="Enter an absolute path on the Paseo host."
            value={editing.target.path} edit={path => update({ target: { kind: "directory", path } })} />}
        <Text style={styles.body}>Checkout</Text>
        <View style={styles.row}>
          <Action label="New worktree" icon="GitBranchPlus" active={editing.checkoutMode === "worktree"} onPress={() => update({ checkoutMode: "worktree" })} />
          <Action label="Current checkout" icon="FolderOpen" active={editing.checkoutMode === "current"} onPress={() => update({ checkoutMode: "current" })} />
        </View>
        <Text style={styles.muted}>{editing.checkoutMode === "worktree" ? "Starts from the checkout’s current commit in a separate worktree." : "Runs in the selected folder and uses its current branch."}</Text>
        <WorkflowInputs workflows={(() => {
          const selected = catalog.workflows.find(item => item.id === editing.workflowId);
          return selected ? [undefined, "github", "gitlab"].flatMap(route => workflowChain(catalog, selected, route as "github" | "gitlab" | undefined).workflows) : [];
        })()} values={editing.parameters ?? {}} edit={parameters => update({ parameters })} />
        <Field label="Task" hint="Describe what the workflow should do each time." value={editing.objective} edit={objective => update({ objective })} multiline />
      </Section>
      <Section title="When to run">
        <Text style={styles.muted}>After a Paseo host or plugin restart, open Workflows once to activate schedules. Once activated, schedules continue while the app is closed. Missed times are skipped without catch-up.</Text>
        <View style={styles.row}>
          <Action label="One time" active={editing.cadence.kind === "once"} onPress={() => { if (editing.cadence.kind === "once") return; update({ cadence: {
            kind: "once", localDate: localDate(editing.cadence.timeZone), localTime: editing.cadence.localTime, timeZone: editing.cadence.timeZone,
          } }); }} />
          <Action label="Daily" active={editing.cadence.kind === "daily"} onPress={() => { if (editing.cadence.kind === "daily") return; update({ cadence: {
            kind: "daily", localTime: editing.cadence.localTime, timeZone: editing.cadence.timeZone,
            weekdays: selectedDays,
          } }); }} />
          <Action label="Weekly" active={editing.cadence.kind === "weekly"} onPress={() => { if (editing.cadence.kind === "weekly") return; update({ cadence: {
            kind: "weekly", localTime: editing.cadence.localTime, timeZone: editing.cadence.timeZone,
            weekdays: selectedDays,
          } }); }} />
        </View>
        {(editing.cadence.kind === "daily" || editing.cadence.kind === "weekly") && <>
          <Text style={styles.muted}>{editing.cadence.kind === "daily" ? "Choose which days the daily schedule runs. All days are selected by default." : "Choose one or more days of the week."}</Text>
          <View style={styles.row}>{weekdays.map((day, index) => <Action key={day} label={day}
            active={selectedDays.includes(index)} onPress={() => toggleDay(index)} />)}</View>
        </>}
        {editing.cadence.kind === "once" && <Field label="Date (YYYY-MM-DD)" placeholder="2026-12-31"
          hint={onceDateIssue} value={editing.cadence.localDate}
          edit={updateOnceDate} />}
        <Field label="Time (24 hour)" placeholder="09:00" hint="Use your local time zone." value={editing.cadence.localTime}
          edit={localTime => updateCadence({ localTime })} />
        <Field label="Time zone" hint="IANA time zone, for example America/Los_Angeles." value={editing.cadence.timeZone}
          edit={timeZone => updateCadence({ timeZone })} />
      </Section>
      <View style={styles.row}>
        <Action label={busy ? "Saving…" : "Save schedule"} icon="Save" primary disabled={busy || !editing.name.trim() || !editing.workflowId || unavailable || !workflow?.enabled ||
          (editing.target.kind === "project" ? !editing.target.projectId : !editing.target.path.trim()) || !editing.objective.trim() ||
          ((editing.cadence.kind === "weekly" || editing.cadence.kind === "daily") && editing.cadence.weekdays?.length === 0) ||
          (editing.cadence.kind === "once" && Boolean(onceDateError))} onPress={() => void save()} />
        <Action label="Cancel" quiet disabled={busy} onPress={() => setEditing(null)} />
      </View>
    </View>}
    {!editing && loading && <Text style={styles.muted}>Loading schedules…</Text>}
    {!editing && !loading && !schedules.length && <Section title="No schedules yet">
      <Text style={styles.body}>Create a schedule to run a workflow automatically at a set time.</Text>
    </Section>}
    {!editing && schedules.map(schedule => {
      const linkedWorkflow = catalog.workflows.find(item => item.id === schedule.workflowId);
      const cadence = schedule.cadence.kind === "once" ? `One time · ${schedule.cadence.localDate} at ${schedule.cadence.localTime}`
        : schedule.cadence.kind === "daily" ? `${schedule.cadence.weekdays && schedule.cadence.weekdays.length > 0 && schedule.cadence.weekdays.length < 7
          ? `${schedule.cadence.weekdays.map(day => weekdays[day]).join(", ")} at` : "Daily at"} ${schedule.cadence.localTime}`
          : `${schedule.cadence.weekdays.map(day => weekdays[day]).join(", ")} at ${schedule.cadence.localTime}`;
      const onceExpired = schedule.cadence.kind === "once" && isPastOnce(schedule.cadence.localDate, schedule.cadence.localTime, schedule.cadence.timeZone);
      const onceStatus = schedule.cadence.kind !== "once" ? undefined
        : schedule.lastRunPhase === "running" ? "Running"
          : schedule.enabled ? "Scheduled"
            : !onceExpired ? "Paused"
            : schedule.lastRunPhase === "succeeded" ? "Completed"
              : schedule.lastRunPhase === "failed" ? "Failed"
                : schedule.lastRunPhase === "skipped" ? "Skipped" : "Expired";
      const canEnable = schedule.cadence.kind !== "once" || !onceExpired;
      return <Section key={schedule.id} title={schedule.name || "Unnamed schedule"}>
        <View style={styles.row}><Text style={styles.body}>{linkedWorkflow?.name ?? "Unavailable workflow"}</Text>
          {onceStatus && <Text style={[styles.muted, onceStatus === "Failed" && { color: colors.danger }]}>{onceStatus}</Text>}
          {!schedule.enabled && !onceStatus && <Text style={styles.muted}>Paused</Text>}</View>
        {!linkedWorkflow && <Text style={[styles.body, { color: colors.danger }]}>The selected workflow was removed. Edit this schedule to choose another workflow.</Text>}
        <Text style={styles.muted}>{schedule.target.kind === "project" ? "Paseo project" : schedule.target.path} · {cadence} · {schedule.cadence.timeZone}</Text>
        {schedule.cadence.kind !== "once" && <Text style={styles.muted}>Next: {schedule.enabled ? nextTime(schedule.nextRunAt) : "Paused"} · Last: {dateTime(schedule.lastRunAt)}{schedule.lastRunPhase ? ` (${schedule.lastRunPhase})` : ""}</Text>}
        {schedule.cadence.kind === "once" && schedule.lastRunAt !== undefined && <Text style={styles.muted}>Last run: {dateTime(schedule.lastRunAt)}</Text>}
        {schedule.lastMessage && <Text style={[styles.body, schedule.lastRunPhase === "failed" && { color: colors.danger }]}>{schedule.lastMessage}</Text>}
        <View style={styles.row}>
          {(schedule.enabled || canEnable) && <Action label={schedule.enabled ? "Pause" : "Enable"} icon={schedule.enabled ? "Pause" : "Play"} disabled={busy} onPress={() => void toggle(schedule)} />}
          <Action label="Edit" icon="Pencil" disabled={busy} onPress={() => begin(schedule)} />
          {schedule.lastRunId && viewRun && <Action label="Open last run" icon="List" onPress={() => viewRun(schedule.lastRunId!)} />}
          <Action label="Delete" icon="Trash2" danger disabled={busy} onPress={() => void erase(schedule)} />
        </View>
      </Section>;
    })}
  </View>;
}
