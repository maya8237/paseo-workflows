import { useEffect, useState } from "react";
import { Text, View } from "react-native";
import { useRpc } from "@getpaseo/plugin/client";
import { schedulesRead, schedulesDelete, schedulesSetEnabled, type Schedule } from "../shared/schedules";
import type { Catalog } from "../shared/builder";
import { Action, Section } from "./controls";
import { useWorkflowTheme } from "./theme";
import { dateTime, nextTime, isPastOnce } from "./schedule-timing";
const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function Schedules({ catalog, viewRun, add, edit }: { catalog: Catalog; viewRun: (id: string) => void; add: () => void; edit: (schedule: Schedule) => void }) {
  const { colors, styles } = useWorkflowTheme();
  const read = useRpc(schedulesRead);
  const remove = useRpc(schedulesDelete); const enable = useRpc(schedulesSetEnabled);
  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [loading, setLoading] = useState(true); const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let disposed = false;
    const reload = () => void read({}).then(result => { if (!disposed) { setSchedules(result.schedules); setError(""); } })
      .catch(problem => { if (!disposed) setError(String(problem)); }).finally(() => { if (!disposed) setLoading(false); });
    reload(); const timer = setInterval(reload, 15000);
    return () => { disposed = true; clearInterval(timer); };
  }, [read]);
  const toggle = async (schedule: Schedule) => { setBusy(true); setError(""); try {
    setSchedules((await enable({ scheduleId: schedule.id, enabled: !schedule.enabled })).schedules);
  } catch (problem) { setError(String(problem)); } finally { setBusy(false); } };
  const erase = async (schedule: Schedule) => { setBusy(true); setError(""); try {
    setSchedules((await remove({ scheduleId: schedule.id })).schedules);
  } catch (problem) { setError(String(problem)); } finally { setBusy(false); } };
  return <View style={styles.stack}>
    <View style={[styles.row, { justifyContent: "space-between" }]}>
      <Text accessibilityRole="header" style={styles.heading}>Scheduled</Text>
      <Action label="Schedule a run" icon="CalendarClock" onPress={add} />
    </View>
    {error && <Text accessibilityLiveRegion="polite" style={[styles.body, { color: colors.danger }]}>{error}</Text>}
    {loading && <Text style={styles.muted}>Loading schedules…</Text>}
    {!loading && !schedules.length && <Text style={styles.muted}>No scheduled runs. Choose Schedule when setting up a run.</Text>}
    {schedules.map(schedule => {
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
          <Action label="Edit" icon="Pencil" disabled={busy} onPress={() => edit(schedule)} />
          {schedule.lastRunId && viewRun && <Action label="Open last run" icon="List" onPress={() => viewRun(schedule.lastRunId!)} />}
          <Action label="Delete" icon="Trash2" danger disabled={busy} onPress={() => void erase(schedule)} />
        </View>
      </Section>;
    })}
  </View>;
}
