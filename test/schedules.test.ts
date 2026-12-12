import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { createSchedules, nextScheduleTime } from "../server/schedules";

test("schedule CRUD persists and enabling assigns a future occurrence", async t => {
  const home = await mkdtemp(join(tmpdir(), "paseo-schedules-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const file = join(home, "plugin-data", "schedules.json");
  const service = createSchedules(async () => ({ id: "run" }), async () => ({ selected: null }), file);
  await service.ready;
  t.after(() => service.dispose());
  const { saved } = await service.save({ name: "Daily", workflowId: "default", target: { kind: "directory", path: "/tmp/project" }, objective: "Review issues", checkoutMode: "worktree", cadence: { kind: "daily", localTime: "09:00", timeZone: "UTC" } });
  assert.equal(saved.enabled, false);
  assert.equal((await service.setEnabled(saved.id, true))[0].enabled, true);
  assert.ok((await service.list())[0].nextRunAt! > Date.now());
  await service.dispose();

  const restored = createSchedules(async () => ({ id: "run" }), async () => ({ selected: null }), file);
  await restored.ready;
  assert.equal((await restored.list())[0].name, "Daily");
  await restored.delete(saved.id);
  assert.deepEqual(await restored.list(), []);
  await restored.dispose();
});

test("weekly schedule resolves local dates through DST", () => {
  const schedule = { cadence: { kind: "weekly" as const, localTime: "09:00", timeZone: "America/New_York", weekdays: [1] } };
  const before = Date.parse("2026-03-02T13:59:00Z"); // Monday 08:59 EST.
  assert.equal(nextScheduleTime(schedule, before), Date.parse("2026-03-02T14:00:00Z"));
  const after = Date.parse("2026-03-02T14:01:00Z");
  assert.equal(nextScheduleTime(schedule, after), Date.parse("2026-03-09T13:00:00Z")); // Monday 09:00 EDT.
});

test("daily weekday selection skips unselected dates while legacy daily entries mean every day", () => {
  const everyDay = { cadence: { kind: "daily" as const, localTime: "09:00", timeZone: "UTC" } };
  const weekdays = { cadence: { kind: "daily" as const, localTime: "09:00", timeZone: "UTC", weekdays: [1, 2, 3, 4, 5] } };
  const mondayAfterRun = Date.parse("2026-12-14T10:00:00Z");
  assert.equal(nextScheduleTime(everyDay, mondayAfterRun), Date.parse("2026-12-15T09:00:00Z"));
  assert.equal(nextScheduleTime(weekdays, mondayAfterRun), Date.parse("2026-12-15T09:00:00Z"));
  const fridayAfterRun = Date.parse("2026-12-18T10:00:00Z");
  assert.equal(nextScheduleTime(weekdays, fridayAfterRun), Date.parse("2026-12-21T09:00:00Z"));
});

test("daily repeated fall-back wall time is consumed once", () => {
  const schedule = { cadence: { kind: "daily" as const, localTime: "01:30", timeZone: "America/New_York" } };
  const first = nextScheduleTime(schedule, Date.parse("2026-11-01T04:00:00Z"));
  assert.equal(first, Date.parse("2026-11-01T05:30:00Z"));
  assert.equal(nextScheduleTime(schedule, first), Date.parse("2026-11-02T06:30:00Z"));
});

test("one-time schedule persists its claim, dispatches once, then observes completion while disabled", async t => {
  const home = await mkdtemp(join(tmpdir(), "paseo-once-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const file = join(home, "schedules.json");
  let now = Date.parse("2026-12-12T12:00:00Z");
  let phase = "running";
  let launches = 0;
  const service = createSchedules(async () => {
    launches++;
    const persisted = JSON.parse(await readFile(file, "utf8"));
    assert.equal(persisted.schedules[0].enabled, false);
    assert.equal(persisted.schedules[0].lastRunPhase, "running");
    assert.equal(persisted.schedules[0].lastRunId, undefined);
    return { id: "one-time-run" };
  }, async () => ({ selected: { phase, messages: [phase] } }), file, () => now);
  await service.ready;
  t.after(() => service.dispose());
  const { saved } = await service.save({
    name: "One time", workflowId: "default", target: { kind: "project", projectId: "project-1" },
    objective: "Review the release", checkoutMode: "worktree",
    cadence: { kind: "once", localDate: "2026-12-12", localTime: "13:00", timeZone: "UTC" },
  });
  assert.equal(saved.enabled, false);
  service.setContext({ paseo: {} } as PluginHandlerContext);
  await service.list();
  await service.setEnabled(saved.id, true);
  assert.equal((await service.list())[0].nextRunAt, Date.parse("2026-12-12T13:00:00Z"));

  now = Date.parse("2026-12-12T13:00:00Z");
  await service.poll();
  let current = (await service.list())[0];
  for (let attempt = 0; attempt < 50 && !current.lastRunId; attempt++) {
    await new Promise<void>(resolve => setTimeout(resolve, 5));
    current = (await service.list())[0];
  }
  assert.equal(launches, 1);
  assert.equal(current.enabled, false);
  assert.equal(current.nextRunAt, undefined);
  assert.equal(current.lastRunId, "one-time-run");
  assert.equal(current.lastRunPhase, "running");

  phase = "succeeded";
  await new Promise<void>(resolve => setTimeout(resolve, 5));
  await service.poll();
  current = (await service.list())[0];
  assert.equal(current.lastRunPhase, "succeeded");
  assert.equal(current.lastMessage, "succeeded");
  assert.equal(launches, 1);
  now = Date.parse("2026-12-12T12:59:00Z"); // A wall-clock rollback must not re-arm the claimed instant.
  await assert.rejects(service.setEnabled(saved.id, true), /already been consumed/);
  await service.dispose();
});

test("one-time schedules reject invalid, nonexistent, and past local dates", async t => {
  const home = await mkdtemp(join(tmpdir(), "paseo-once-validation-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const service = createSchedules(async () => ({ id: "unexpected" }), async () => ({ selected: null }), join(home, "schedules.json"),
    () => Date.parse("2026-12-12T12:00:00Z"));
  await service.ready;
  t.after(() => service.dispose());
  const draft = {
    name: "One time", workflowId: "default", target: { kind: "directory" as const, path: "/tmp/project" },
    objective: "Review release", checkoutMode: "worktree" as const,
  };
  await assert.rejects(service.save({ ...draft, cadence: { kind: "once", localDate: "2026-02-30", localTime: "13:00", timeZone: "UTC" } }));
  await assert.rejects(service.save({ ...draft, cadence: { kind: "once", localDate: "2026-12-12", localTime: "11:00", timeZone: "UTC" } }), /future/);
  await assert.rejects(service.save({ ...draft, cadence: { kind: "once", localDate: "2026-03-08", localTime: "02:30", timeZone: "America/New_York" } }), /does not exist/);
  assert.deepEqual(await service.list(), []);
});

test("missed one-time occurrence disables on restart without catch-up", async t => {
  const home = await mkdtemp(join(tmpdir(), "paseo-once-expired-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const file = join(home, "schedules.json");
  let now = Date.parse("2026-12-12T12:00:00Z");
  const first = createSchedules(async () => ({ id: "unexpected" }), async () => ({ selected: null }), file, () => now);
  await first.ready;
  const { saved } = await first.save({ name: "One time", workflowId: "default", target: { kind: "directory", path: "/tmp/project" },
    objective: "Review", checkoutMode: "worktree", cadence: { kind: "once", localDate: "2026-12-12", localTime: "13:00", timeZone: "UTC" } });
  await first.setEnabled(saved.id, true);
  await first.dispose();

  now = Date.parse("2026-12-12T13:01:00Z");
  const restarted = createSchedules(async () => ({ id: "unexpected" }), async () => ({ selected: null }), file, () => now);
  await restarted.ready;
  const [missed] = await restarted.list();
  assert.equal(missed.enabled, false);
  assert.equal(missed.nextRunAt, undefined);
  assert.equal(missed.lastRunPhase, "skipped");
  assert.match(missed.lastMessage ?? "", /offline/);
  await restarted.dispose();
});

test("editing a one-time schedule preserves pause until explicitly enabled", async t => {
  const home = await mkdtemp(join(tmpdir(), "paseo-once-rearm-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const now = Date.parse("2026-12-12T14:00:00Z");
  const service = createSchedules(async () => ({ id: "unexpected" }), async () => ({ selected: null }), join(home, "schedules.json"), () => now);
  await service.ready;
  t.after(() => service.dispose());
  const draft = { name: "One time", workflowId: "default", target: { kind: "directory" as const, path: "/tmp/project" },
    objective: "Review", checkoutMode: "worktree" as const };
  const { saved } = await service.save({ ...draft, cadence: { kind: "once", localDate: "2026-12-13", localTime: "13:00", timeZone: "UTC" } });
  const rearmed = await service.save({ ...draft, id: saved.id, cadence: { kind: "once", localDate: "2026-12-14", localTime: "13:00", timeZone: "UTC" } });
  assert.equal(rearmed.saved.enabled, false);
  const enabled = await service.setEnabled(saved.id, true);
  assert.equal(enabled[0].enabled, true);
  assert.equal(enabled[0].nextRunAt, Date.parse("2026-12-14T13:00:00Z"));
});
