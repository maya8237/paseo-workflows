import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { inputValues } from "./inputs";
import { runInput } from "./workflow";

const id = z.string().min(1).max(120);
const target = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("project"), projectId: z.string().min(1).max(512) }),
  z.object({ kind: z.literal("directory"), path: z.string().trim().min(1).max(4096) }),
]);
const cadence = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("daily"), localTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/), timeZone: z.string().min(1).max(100), weekdays: z.array(z.number().int().min(0).max(6)).min(1).max(7).optional() }),
  z.object({ kind: z.literal("weekly"), localTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/), timeZone: z.string().min(1).max(100), weekdays: z.array(z.number().int().min(0).max(6)).min(1).max(7) }),
  z.object({ kind: z.literal("once"), localDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
    const [year, month, day] = value.split("-").map(Number);
    const date = new Date(Date.UTC(year, month - 1, day));
    return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  }, "Enter a real calendar date."), localTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/), timeZone: z.string().min(1).max(100) }),
]);
export const scheduleDraft = z.object({
  enabled: z.boolean().optional(),
  id: id.optional(), name: z.string().trim().min(1).max(120), workflowId: z.string().min(1).max(80), target,
  parameters: inputValues.optional(),
  objective: runInput.shape.objective,
  title: runInput.shape.title.optional(), remote: runInput.shape.remote.optional(),
  jobs: runInput.shape.jobs.optional(), waitMinutes: runInput.shape.waitMinutes.optional(),
  agentOverrides: runInput.shape.agentOverrides,
  automatic: runInput.shape.automatic,
  checkoutMode: z.enum(["worktree", "current"]).default("current"), cadence,
});
const schedule = scheduleDraft.extend({
  // Existing saved schedules that omitted this field used a worktree.
  checkoutMode: z.enum(["worktree", "current"]).default("worktree"),
  id, enabled: z.boolean(), nextRunAt: z.number().optional(), lastRunAt: z.number().optional(),
  lastRunPhase: z.enum(["running", "succeeded", "failed", "skipped"]).optional(), lastRunId: z.string().optional(), lastMessage: z.string().optional(),
});
export type ScheduleDraft = z.output<typeof scheduleDraft>;
export type Schedule = z.output<typeof schedule>;
export const schedulesRead = defineRpc({ name: "workflow.schedules.read", input: z.object({}), output: z.object({ schedules: z.array(schedule) }) });
export const schedulesSave = defineRpc({ name: "workflow.schedules.save", input: z.object({ schedule: scheduleDraft }), output: z.object({ schedules: z.array(schedule), saved: schedule }) });
export const schedulesDelete = defineRpc({ name: "workflow.schedules.delete", input: z.object({ scheduleId: id }), output: z.object({ schedules: z.array(schedule) }) });
export const schedulesSetEnabled = defineRpc({ name: "workflow.schedules.set-enabled", input: z.object({ scheduleId: id, enabled: z.boolean() }), output: z.object({ schedules: z.array(schedule) }) });
// Friendly names for client callers.
export const readSchedules = schedulesRead;
export const saveSchedule = schedulesSave;
export const deleteSchedule = schedulesDelete;
export const setScheduleEnabled = schedulesSetEnabled;
