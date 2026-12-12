import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { git } from "../server/git";
import { createRunHistory } from "../server/run-history";
import { createWorkflowRuns } from "../server/runs";
import { runInput } from "../shared/workflow";
import { test } from "node:test";
import { template, workflowChain, workflowLibrary, workflowNodes } from "../shared/builder";

test("Default Switch selects the matching provider workflow and falls back to local work", () => {
  const catalog = workflowLibrary.schema.parse({});
  const entry = catalog.workflows.find(item => item.id === "default")!;
  assert.equal(workflowNodes(entry).get("call")?.enabled, true);
  assert.deepEqual(workflowChain(catalog, entry).workflows.map(item => item.id), ["default"]);
  assert.deepEqual(workflowChain(catalog, entry, "github").workflows.map(item => item.id),
    ["default", "github-pr-repair"]);
  assert.deepEqual(workflowChain(catalog, entry, "gitlab").workflows.map(item => item.id),
    ["default", "gitlab-mr-repair"]);
});


test("calling shipped Default applies its local fallback before launch validation", async t => {
  const home = await mkdtemp(join(tmpdir(), "paseo-called-default-"));
  const runs = createWorkflowRuns(createRunHistory(home));
  t.after(async () => { await runs.dispose(); await rm(home, { recursive: true, force: true }); });
  const catalog = workflowLibrary.schema.parse({});
  const parent = template("default", "fetch-request", "Fetch request");
  parent.steps = [{ stage: "call", enabled: true, agentId: null, targetWorkflowId: "default", before: [], after: [], commands: [] }];
  // Keep the shipped Switch, autoRoute, and delivery defaults. No model is needed here.
  const child = catalog.workflows.find(item => item.id === "default")!;
  child.steps = child.steps.filter(node => !["plan", "implement", "check", "review", "fix", "final"].includes(node.stage));
  catalog.workflows.unshift(parent);
  const started = await runs.start(runInput.parse({ workflowId: parent.id, objective: "Implement fetched request", checkoutMode: "current",
    target: { kind: "directory", path: home }, remote: "origin", jobs: [], waitMinutes: 1 }), catalog,
  { paseo: {} } as PluginHandlerContext, { github: false, gitlab: false });
  const deadline = Date.now() + 3000;
  let selected = (await runs.read(started.id)).selected;
  while (!selected?.finishedAt && Date.now() < deadline) { await pause(10); selected = (await runs.read(started.id)).selected; }
  assert.equal(selected?.phase, "succeeded", selected?.messages.join("\n"));
  assert.ok(selected?.events.some(event => event.title === "Started Default"));
  assert.ok(!selected?.events.some(event => ["Push", "Commit"].includes(event.title)));
});


test("a called Default chooses its local fallback despite the parent provider route", async t => {
  const home = await mkdtemp(join(tmpdir(), "paseo-called-fallback-"));
  const repo = join(home, "repo");
  await mkdir(repo);
  const signal = new AbortController().signal;
  await git(repo, signal, "init", "-b", "main");
  await git(repo, signal, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-m", "Initial");
  await git(repo, signal, "remote", "add", "origin", "https://github.com/sample/repo.git");
  const runs = createWorkflowRuns(createRunHistory(home));
  t.after(async () => { await runs.dispose(); await rm(home, { recursive: true, force: true }); });
  const catalog = workflowLibrary.schema.parse({});
  const parent = template("default", "fetch-request", "Fetch request");
  parent.steps = [{ stage: "call", enabled: true, agentId: null, targetWorkflowId: "default", before: [], after: [], commands: [] }];
  const child = catalog.workflows.find(item => item.id === "default")!;
  child.steps = child.steps.filter(node => !["plan", "implement", "check", "review", "fix", "final"].includes(node.stage));
  workflowNodes(child).get("call")!.routes!.fallback = "local-finish";
  catalog.workflows.unshift(parent);
  catalog.workflows.push({ ...template("default", "local-finish", "Local finish"), steps: [] });
  const started = await runs.start(runInput.parse({ workflowId: parent.id, objective: "Implement fetched request", checkoutMode: "current",
    target: { kind: "directory", path: repo }, remote: "origin", jobs: [], waitMinutes: 1 }), catalog,
  { paseo: {} } as PluginHandlerContext, { github: false, gitlab: false });
  const deadline = Date.now() + 3000;
  let selected = (await runs.read(started.id)).selected;
  while (!selected?.finishedAt && Date.now() < deadline) { await pause(10); selected = (await runs.read(started.id)).selected; }
  assert.equal(selected?.phase, "succeeded", selected?.messages.join("\n"));
  assert.ok(selected?.events.some(event => event.title === "Started Local finish"));
  assert.ok(!selected?.events.some(event => event.title === "Started GitHub PR Repair"));
});

test("Empty template has no steps or automatic provider routing", () => {
  const empty = template("empty", "empty-workflow", "Empty");
  assert.equal(empty.kind, "default");
  assert.deepEqual(empty.steps, []);
  assert.equal(empty.autoRoute, false);
  const catalog = workflowLibrary.schema.parse({ workflows: [empty] });
  assert.ok(workflowNodes(catalog.workflows[0]).available.includes("fetch"));
  assert.ok(workflowNodes(catalog.workflows[0]).available.includes("plan"));
});
