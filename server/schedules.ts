import { randomUUID } from "node:crypto";
import { mkdir, open, readFile, rename, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { scheduleDraft, type Schedule, type ScheduleDraft } from "../shared/schedules";

const scheduleSchema = z.object({
  id: z.string(), name: z.string(), workflowId: z.string(),
  target: z.discriminatedUnion("kind", [z.object({ kind: z.literal("project"), projectId: z.string() }), z.object({ kind: z.literal("directory"), path: z.string() })]),
  objective: z.string(), checkoutMode: z.enum(["worktree", "current"]),
  cadence: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("daily"), localTime: z.string(), timeZone: z.string(), weekdays: z.array(z.number()).optional() }),
    z.object({ kind: z.literal("weekly"), localTime: z.string(), timeZone: z.string(), weekdays: z.array(z.number()) }),
    z.object({ kind: z.literal("once"), localDate: z.string(), localTime: z.string(), timeZone: z.string() }),
  ]), enabled: z.boolean(), nextRunAt: z.number().optional(), lastRunAt: z.number().optional(),
  lastRunPhase: z.enum(["running", "succeeded", "failed", "skipped"]).optional(), lastRunId: z.string().optional(), lastMessage: z.string().optional(),
});
const document = z.object({ schedules: z.array(scheduleSchema) });
const defaultFile = join(process.env.PASEO_HOME || join(homedir(), ".paseo"), "plugin-data", "paseo-workflows", "schedules.json");

function zonedParts(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(date);
  const get = (type: string) => parts.find(part => part.type === type)!.value;
  return { year: Number(get("year")), month: Number(get("month")), day: Number(get("day")), hour: Number(get("hour")), minute: Number(get("minute")), weekday: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(get("weekday")) };
}

function instantForLocalDate(localDate: string, localTime: string, timeZone: string): number {
  const [year, month, day] = localDate.split("-").map(Number);
  const [hour, minute] = localTime.split(":").map(Number);
  const wall = Date.UTC(year, month - 1, day, hour, minute);
  const offsets = new Set<number>();
  for (const delta of [-36, -24, -12, 0, 12, 24, 36]) {
    const sample = wall + delta * 3600000;
    const p = zonedParts(new Date(sample), timeZone);
    offsets.add(Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - sample);
  }
  const matches = [...offsets].map(offset => wall - offset).filter(instant => {
    const p = zonedParts(new Date(instant), timeZone);
    return p.year === year && p.month === month && p.day === day && p.hour === hour && p.minute === minute;
  }).sort((a, b) => a - b);
  if (!matches.length) throw new Error("This local time does not exist because of a clock change.");
  return matches[0];
}

// Find a future instant whose wall-clock fields match the requested local time. A nonexistent
// DST time is skipped that day; an ambiguous fall-back time runs at its first occurrence.
export function nextScheduleTime(schedule: Pick<Schedule, "cadence">, after = Date.now()): number {
  const { cadence } = schedule;
  if (cadence.kind === "once") {
    const instant = instantForLocalDate(cadence.localDate, cadence.localTime, cadence.timeZone);
    if (instant <= after) throw new Error("A one-time schedule must be in the future.");
    return instant;
  }
  const [hour, minute] = cadence.localTime.split(":").map(Number);
  const allowed = cadence.weekdays ? new Set(cadence.weekdays) : undefined;
  const initial = zonedParts(new Date(after), cadence.timeZone);
  const start = new Date(Date.UTC(initial.year, initial.month - 1, initial.day));
  for (let day = 0; day < 10; day++) {
    const date = new Date(start.getTime() + day * 86400000);
    const year = date.getUTCFullYear(), month = date.getUTCMonth() + 1, dateOfMonth = date.getUTCDate();
    const weekday = date.getUTCDay();
    if (allowed && !allowed.has(weekday)) continue;
    // A fall-back hour can contain the same wall time twice. Once the first
    // occurrence has passed, this date's schedule slot is already consumed.
    if (day === 0 && (initial.hour > hour || (initial.hour === hour && initial.minute >= minute))) continue;
    const wall = Date.UTC(year, month - 1, dateOfMonth, hour, minute);
    // Sample nearby zone offsets, then validate candidates. This handles both DST
    // transitions and chooses the first occurrence of an ambiguous fall-back time.
    const offsets = new Set<number>();
    for (const delta of [-36, -24, -12, 0, 12, 24, 36]) {
      const sample = wall + delta * 3600000;
      const p = zonedParts(new Date(sample), cadence.timeZone);
      offsets.add(Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - sample);
    }
    const candidates = [...offsets].map(offset => wall - offset).filter(instant => {
      if (instant <= after) return false;
      const p = zonedParts(new Date(instant), cadence.timeZone);
      return p.year === year && p.month === month && p.day === dateOfMonth && p.hour === hour && p.minute === minute;
    }).sort((a, b) => a - b);
    if (candidates.length) return candidates[0];
  }
  throw new Error("Could not find the next scheduled time.");
}

export function createSchedules(start: (schedule: Schedule, context: PluginHandlerContext) => Promise<{ id: string }>, readRun: (id: string) => Promise<{ selected: { phase: string; messages: string[] } | null }>, file = defaultFile, now = () => Date.now()) {
  const directory = dirname(file);
  let schedules: Schedule[] = [];
  let pending = Promise.resolve();
  let disposed = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  let handlerContext: PluginHandlerContext | undefined;
  let contextReady = false;
  let bindingStarted = false;
  const inFlight = new Set<string>();
  const tasks = new Set<Promise<void>>();
  const saveFile = async () => {
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const tmp = join(directory, `schedules-${randomUUID()}.tmp`);
    try {
      const handle = await open(tmp, "wx", 0o600);
      try { await handle.writeFile(JSON.stringify({ schedules })); } finally { await handle.close(); }
      await rename(tmp, file);
    } finally { await rm(tmp, { force: true }).catch(() => {}); }
  };
  const persist = () => {
    const next = pending.then(saveFile);
    pending = next.catch(() => {});
    return next;
  };
  const refreshNext = (entry: Schedule) => { entry.nextRunAt = entry.enabled ? nextScheduleTime(entry, now()) : undefined; };
  async function tick() {
    if (disposed) return;
    const currentTime = now();
    let changed = false;
    const before = structuredClone(schedules);
    const dueEntries: { entry: Schedule; context: PluginHandlerContext }[] = [];
    for (const entry of schedules) {
      if (!entry.enabled || !entry.nextRunAt || entry.nextRunAt > currentTime || inFlight.has(entry.id)) continue;
      if (!handlerContext || !contextReady) continue;
      if (entry.cadence.kind === "once") {
        entry.enabled = false;
        delete entry.nextRunAt;
      }
      if (entry.lastRunPhase === "running") {
        if (entry.cadence.kind !== "once") entry.nextRunAt = nextScheduleTime(entry, entry.nextRunAt);
        entry.lastRunAt = currentTime;
        entry.lastRunPhase = "skipped";
        entry.lastMessage = "Skipped this occurrence because the previous run is still active.";
        changed = true;
        continue;
      }
      // Advance and persist the slot before starting so restart or a slow launch cannot replay it.
      const due = entry.nextRunAt;
      if (entry.cadence.kind !== "once") entry.nextRunAt = nextScheduleTime(entry, due);
      entry.lastRunAt = currentTime;
      entry.lastRunPhase = "running";
      entry.lastMessage = undefined;
      delete entry.lastRunId;
      inFlight.add(entry.id);
      dueEntries.push({ entry, context: handlerContext });
      changed = true;
    }
    if (changed) {
      try { await persist(); }
      catch (error) {
        schedules = before;
        for (const { entry } of dueEntries) inFlight.delete(entry.id);
        console.error("Could not persist schedule claims; no scheduled run was started.", error instanceof Error ? error.message : "Unknown error");
        return;
      }
    }
    if (disposed) return;
    // Persist the claimed slot before launching anything so a restart cannot replay it.
    for (const { entry, context } of dueEntries) {
      const task = (async () => {
        try {
          const run = await start(entry, context);
          entry.lastRunId = run.id;
          const status = await readRun(run.id);
          const selected = status.selected;
          if (selected && ["succeeded", "failed", "cancelled"].includes(selected.phase)) {
            entry.lastRunPhase = selected.phase === "succeeded" ? "succeeded" : "failed";
            entry.lastMessage = selected.messages.at(-1)?.slice(0, 500);
          }
        } catch (error) {
          entry.lastRunPhase = "skipped";
          entry.lastMessage = (error instanceof Error ? error.message : String(error)).slice(0, 500);
        } finally {
          inFlight.delete(entry.id);
          await persist().catch(() => {});
        }
      })();
      tasks.add(task);
      void task.then(() => tasks.delete(task), () => tasks.delete(task));
    }
    // Observe terminal status while retaining a single pending launch per schedule.
    for (const entry of schedules) if (entry.lastRunPhase === "running" && entry.lastRunId && !inFlight.has(entry.id)) {
      try {
        const current = (await readRun(entry.lastRunId)).selected;
        if (current && ["succeeded", "failed", "cancelled"].includes(current.phase)) {
          entry.lastRunPhase = current.phase === "succeeded" ? "succeeded" : "failed";
          entry.lastMessage = current.messages.at(-1)?.slice(0, 500);
          await persist().catch(() => {});
        }
      } catch { /* Run history may have pruned an old record. */ }
    }
  }
  async function load() {
    let stored = false;
    try { schedules = document.parse(JSON.parse(await readFile(file, "utf8"))).schedules; stored = true; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error("The saved workflow schedules are invalid."); }
    for (const entry of schedules) {
      if (entry.enabled && entry.nextRunAt !== undefined && entry.nextRunAt <= now()) {
        entry.lastRunAt = entry.nextRunAt;
        entry.lastRunPhase = "skipped";
        entry.lastMessage = "Skipped a missed occurrence while the host was offline; it will not catch up.";
        if (entry.cadence.kind === "once") { entry.enabled = false; delete entry.nextRunAt; }
      }
      if (entry.lastRunPhase === "running") { entry.lastRunPhase = "skipped"; entry.lastMessage = "Plugin restarted before the scheduled run could be confirmed."; }
      if (entry.enabled) {
        try { refreshNext(entry); } catch { entry.enabled = false; delete entry.nextRunAt; entry.lastMessage = "Invalid timezone or schedule; edit this schedule to re-enable it."; }
      } else delete entry.nextRunAt;
    }
    if (stored || schedules.length) await persist();
    timer = setInterval(() => { void tick().catch(error => console.error("Paseo Workflows schedule tick failed.", error instanceof Error ? error.message : "Unknown error")); }, 30000);
    timer.unref?.();
    void tick().catch(error => console.error("Paseo Workflows schedule tick failed.", error instanceof Error ? error.message : "Unknown error"));
  }
  const ready = load();
  const list = () => structuredClone(schedules);
  return {
    ready,
    setContext(context: PluginHandlerContext) {
      handlerContext = context;
      if (!bindingStarted) {
        bindingStarted = true;
        const currentTime = now();
        let missed = false;
        for (const entry of schedules) if (entry.enabled && entry.nextRunAt !== undefined && entry.nextRunAt <= currentTime) {
          entry.lastRunAt = entry.nextRunAt;
          entry.lastRunPhase = "skipped";
          entry.lastMessage = "Skipped a missed occurrence while the scheduler was inactive; it will not catch up.";
          if (entry.cadence.kind === "once") { entry.enabled = false; delete entry.nextRunAt; }
          else entry.nextRunAt = nextScheduleTime(entry, currentTime);
          missed = true;
        }
        if (missed || schedules.length) void persist().then(() => { contextReady = true; }, error => {
          bindingStarted = false;
          console.error("Could not persist missed schedule occurrences.", error instanceof Error ? error.message : "Unknown error");
        });
        else contextReady = true;
      }
    },
    list: async () => { await ready; await pending; return list(); },
    save: async (draft: ScheduleDraft) => {
      await ready; await pending;
      const parsed = scheduleDraft.parse(draft);
      // Intl validates IANA timezone names; compute before replacing persisted state.
      zonedParts(new Date(), parsed.cadence.timeZone);
      if (parsed.cadence.kind === "once") nextScheduleTime({ cadence: parsed.cadence }, now());
      const id = parsed.id ?? randomUUID();
      const prior = schedules.find(item => item.id === id);
      const saved: Schedule = { ...parsed, id, enabled: prior?.enabled ?? false,
        ...(prior?.lastRunAt !== undefined ? { lastRunAt: prior.lastRunAt } : {}),
        ...(prior?.lastRunPhase ? { lastRunPhase: prior.lastRunPhase } : {}),
        ...(prior?.lastRunId ? { lastRunId: prior.lastRunId } : {}), ...(prior?.lastMessage ? { lastMessage: prior.lastMessage } : {}) };
      refreshNext(saved);
      schedules = prior ? schedules.map(item => item.id === id ? saved : item) : [...schedules, saved];
      await persist(); return { schedules: list(), saved: structuredClone(saved) };
    },
    delete: async (id: string) => {
      await ready; await pending;
      const remaining = schedules.filter(item => item.id !== id);
      if (remaining.length === schedules.length) throw new Error("This workflow schedule is unavailable.");
      schedules = remaining; await persist(); return list();
    },
    setEnabled: async (id: string, enabled: boolean) => {
      await ready; await pending;
      const entry = schedules.find(item => item.id === id);
      if (!entry) throw new Error("This workflow schedule is unavailable.");
      if (enabled) {
        zonedParts(new Date(), entry.cadence.timeZone);
        const nextRunAt = nextScheduleTime(entry, now());
        if (entry.cadence.kind === "once" && entry.lastRunAt !== undefined && nextRunAt <= entry.lastRunAt) {
          throw new Error("This one-time occurrence has already been consumed. Edit it to a later local date and time.");
        }
        entry.enabled = true; entry.nextRunAt = nextRunAt;
      }
      else { entry.enabled = false; delete entry.nextRunAt; }
      await persist(); return list();
    },
    async dispose() { disposed = true; if (timer) clearInterval(timer); await Promise.allSettled([...tasks]); await pending; },
    poll: tick,
  };
}
