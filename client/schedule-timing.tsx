import { Text, View } from "react-native";
import type { ScheduleDraft } from "../shared/schedules";
import { Action, Field, Section } from "./controls";
import { useWorkflowTheme } from "./theme";

const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const allDays = weekdays.map((_, index) => index);
export const dateTime = (value?: number) => value ? new Date(value).toLocaleString() : "Not run yet";
export const nextTime = (value?: number) => value ? new Date(value).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "Not scheduled";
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
export const isPastOnce = (date: string, time: string, timeZone: string) => {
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


export const defaultCadence = (): ScheduleDraft["cadence"] => ({ kind: "once", localDate: localDate(localZone()), localTime: "09:00", timeZone: localZone() });
export function cadenceIssue(cadence: ScheduleDraft["cadence"]) {
  try { new Intl.DateTimeFormat("en", { timeZone: cadence.timeZone }).format(); } catch { return "Enter a valid IANA time zone."; }
  if (!validTime(cadence.localTime)) return "Enter a valid time as HH:MM.";
  if (cadence.kind === "once") {
    if (!validDate(cadence.localDate)) return "Enter a valid date as YYYY-MM-DD.";
    if (isPastOnce(cadence.localDate, cadence.localTime, cadence.timeZone)) return "Choose a future date and time.";
  } else if (cadence.weekdays?.length === 0) return "Choose at least one day.";
  return "";
}
export function ScheduleTiming({ cadence, change }: { cadence: ScheduleDraft["cadence"]; change: (value: ScheduleDraft["cadence"]) => void }) {
  const { styles } = useWorkflowTheme();
  const selectedDays = cadence.kind === "once" ? allDays : cadence.weekdays ?? allDays;
  const switchKind = (kind: ScheduleDraft["cadence"]["kind"]) => {
    if (kind === cadence.kind) return;
    const common = { localTime: cadence.localTime, timeZone: cadence.timeZone };
    change(kind === "once" ? { ...common, kind, localDate: localDate(cadence.timeZone) } : { ...common, kind, weekdays: selectedDays });
  };
  return <Section title="When to run">
    <View style={styles.row}>{(["once", "daily", "weekly"] as const).map(kind => <Action key={kind}
      label={kind === "once" ? "One time" : kind === "daily" ? "Daily" : "Weekly"} active={cadence.kind === kind} onPress={() => switchKind(kind)} />)}</View>
    {cadence.kind !== "once" && <View style={styles.row}>{weekdays.map((day, index) => <Action key={day} label={day}
      active={selectedDays.includes(index)} onPress={() => change({ ...cadence, weekdays: selectedDays.includes(index)
        ? selectedDays.filter(value => value !== index) : [...selectedDays, index].sort() })} />)}</View>}
    {cadence.kind === "once" && <Field label="Date (YYYY-MM-DD)" value={cadence.localDate} edit={localDate => change({ ...cadence, localDate })} />}
    <Field label="Time (24 hour)" placeholder="09:00" value={cadence.localTime} edit={localTime => change({ ...cadence, localTime })} />
    <Field label="Time zone" hint="IANA time zone, for example America/Los_Angeles." value={cadence.timeZone} edit={timeZone => change({ ...cadence, timeZone })} />
    <Text style={styles.muted}>After a host restart, open Workflows once to activate schedules. They then continue while the app is closed. Missed times are skipped.</Text>
  </Section>;
}
