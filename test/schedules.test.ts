import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { createSchedules, nextScheduleTime } from "../server/schedules";
import { scheduleDraft, schedulesRead } from "../shared/schedules";

test("new schedules use the current checkout while old saved schedules retain worktrees", () => {
  const draft = { name: "Daily", workflowId: "default", target: { kind: "directory" as const, path: "/tmp/project" },
    objective: "Review issues", cadence: { kind: "daily" as const, localTime: "09:00", timeZone: "UTC" } };
  assert.equal(scheduleDraft.parse(draft).checkoutMode, "current");
  assert.equal(schedulesRead.output.parse({ schedules: [{ ...draft, id: "daily", enabled: false }] }).schedules[0].checkoutMode, "worktree");
});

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

test("schedule run options and parameters survive restart", async t => {
  const home = await mkdtemp(join(tmpdir(), "paseo-schedule-options-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const file = join(home, "schedules.json");
  const service = createSchedules(async () => ({ id: "unused" }), async () => ({ selected: null }), file);
  await service.ready;
  const draft = { name: "Configured", workflowId: "fetch", target: { kind: "directory" as const, path: "/tmp/project" },
    objective: "", parameters: { "fetch.item": "PROJ-123" }, title: "Issue fix", remote: "upstream", jobs: ["test"], waitMinutes: 7,
    agentOverrides: [{ id: "fetcher", provider: "codex/model", mode: "read-only", instructions: "Read item", skills: [] }],
    checkoutMode: "current" as const, cadence: { kind: "daily" as const, localTime: "09:00", timeZone: "UTC" } };
  const { saved } = await service.save(draft);
  await service.dispose();
  const restarted = createSchedules(async () => ({ id: "unused" }), async () => ({ selected: null }), file);
  await restarted.ready;
  t.after(() => restarted.dispose());
  const [loaded] = await restarted.list();
  assert.deepEqual(loaded, JSON.parse(JSON.stringify(saved)));
  assert.deepEqual(loaded.parameters, draft.parameters);
  assert.deepEqual(loaded.agentOverrides, draft.agentOverrides);
});

test("plugin schedule save and enable validate required inputs across call routes", async t => {
  const { default: contribute } = await import("../index.server");
  const { template, workflowLibrary } = await import("../shared/builder");
  const home = await mkdtemp(join(tmpdir(), "paseo-schedule-inputs-"));
  const previousHome = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home;
  const values = workflowLibrary.schema.parse({});
  const parent = { ...template("empty", "fetch", "Fetch"), steps: [{ stage: "call" as const, enabled: true,
    agentId: null, routes: { github: "child" }, before: [], after: [], commands: [] }] };
  const child = { ...template("empty", "child", "Child"), inputs: [{ id: "item", name: "Issue key", required: true }] };
  values.workflows = [parent, child, template("empty", "local", "Local"), template("gitlab", "delivery", "Delivery"),
    { ...template("empty", "scoped", "Scoped"), projectId: "project-1" }];
  values.projectConfigs = [{ projectId: "project-1", variables: {}, agents: [], skills: [], hooks: [], customNodes: [], checks: [], workflows: [{
    ...values.workflows[4], inputs: [{ id: "ticket", name: "Project ticket", required: true }],
  }] }];
  const handlers = new Map<string, (input: unknown, context: PluginHandlerContext) => Promise<unknown>>();
  const dispose = contribute({
    registerSettings: ({ id }: { id: string }) => ({ read: async () => ({ status: "ready", revision: "legacy-revision",
      values: id === "workflow-library" ? values : id === "agent-tools" ? { enabled: false } : { github: true, gitlab: true } }) }),
    handle: ({ name }: { name: string }, handler: (input: unknown, context: PluginHandlerContext) => Promise<unknown>) => handlers.set(name, handler),
    addHook: () => {},
  } as unknown as Parameters<typeof contribute>[0]);
  t.after(async () => {
    await dispose?.();
    if (previousHome === undefined) delete process.env.PASEO_HOME; else process.env.PASEO_HOME = previousHome;
    await rm(home, { recursive: true, force: true });
  });
  const context = { paseo: {} } as PluginHandlerContext;
  const draft = { name: "Issue", workflowId: "fetch", target: { kind: "directory", path: "/tmp/project" }, objective: "",
    checkoutMode: "worktree", cadence: { kind: "daily", localTime: "09:00", timeZone: "UTC" } };
  const save = (schedule: unknown) => handlers.get("workflow.schedules.save")!({ schedule }, context);
  await assert.rejects(save(draft), /Enter Issue key/);
  await assert.rejects(save({ ...draft, workflowId: "local" }), /Enter a task or workflow input/);
  await save({ ...draft, workflowId: "delivery" });
  const valid = { ...draft, parameters: { "child.item": "PROJ-123" } };
  const result = await save(valid) as { saved: { id: string; enabled: boolean } };
  assert.equal(result.saved.enabled, false);
  child.inputs.push({ id: "space", name: "Space", required: true });
  await handlers.get("catalog.save")!({ revision: "legacy-revision", values }, context);
  await assert.rejects(handlers.get("workflow.schedules.set-enabled")!({ scheduleId: result.saved.id, enabled: true }, context), /Enter Space/);
  const feed = await handlers.get("workflow.schedules.read")!({}, context) as { schedules: { enabled: boolean }[] };
  assert.ok(feed.schedules.every(schedule => !schedule.enabled), "Invalid enable does not change paused schedule state.");
  await assert.rejects(save({ ...valid, workflowId: "missing" }), /enabled workflow/);
  await assert.rejects(save({ ...draft, workflowId: "scoped", objective: "Review" }), /only in its Paseo project/);
  await assert.rejects(save({ ...draft, workflowId: "scoped", objective: "Review", target: { kind: "project", projectId: "wrong" } }), /only in its Paseo project/);
  await assert.rejects(save({ ...draft, workflowId: "scoped", objective: "Review", target: { kind: "project", projectId: "project-1" } }), /Enter Project ticket/);
  await save({ ...draft, workflowId: "scoped", objective: "Review", target: { kind: "project", projectId: "project-1" },
    parameters: { "scoped.ticket": "PROJ-123" } });
});


test("a schedule can be created enabled atomically while legacy saves remain paused", async t => {
  const home = await mkdtemp(join(tmpdir(), "paseo-enabled-schedule-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const service = createSchedules(async () => ({ id: "unused" }), async () => ({ selected: null }), join(home, "schedules.json"),
    () => Date.parse("2026-12-12T12:00:00Z"));
  await service.ready;
  t.after(() => service.dispose());
  const draft = { name: "Run later", workflowId: "default", target: { kind: "directory" as const, path: "/tmp/project" },
    objective: "Review", checkoutMode: "worktree" as const, cadence: { kind: "once" as const, localDate: "2026-12-13", localTime: "13:00", timeZone: "UTC" } };
  const legacy = await service.save(draft);
  assert.equal(legacy.saved.enabled, false);
  const active = await service.save({ ...draft, enabled: true });
  assert.equal(active.saved.enabled, true);
  assert.equal(active.saved.nextRunAt, Date.parse("2026-12-13T13:00:00Z"));
  const unchanged = await service.save({ ...draft, id: active.saved.id });
  assert.equal(unchanged.saved.enabled, true);
  const paused = await service.save({ ...draft, id: active.saved.id, enabled: false });
  assert.equal(paused.saved.enabled, false);
  assert.equal(paused.saved.nextRunAt, undefined);
});
