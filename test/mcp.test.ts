import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import type { AgentToolContext, PluginHandlerContext, PluginServerContext, PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import contribute from "../index.server";
import { workflowLibrary, type Catalog } from "../shared/builder";
import { workflowRunAgentLabel, type CatalogSnapshot } from "../shared/catalog";
import { git } from "../server/git";

test("Paseo tools share the editor catalog, enforce revisions, and run the saved workflow", async t => {
  const home = await mkdtemp(join(tmpdir(), "paseo-catalog-"));
  const previousHome = process.env.PASEO_HOME;
  process.env.PASEO_HOME = home;
  t.after(async () => {
    if (previousHome === undefined) delete process.env.PASEO_HOME;
    else process.env.PASEO_HOME = previousHome;
    await rm(home, { force: true, recursive: true });
  });

  const registered = new Map<string, (input: unknown, context: unknown) => unknown>();
  let openAgent: ((input: { request: PluginSessionOpenRequest }) => Promise<PluginSessionOpenRequest | undefined>) | undefined;
  let enabled = true;
  const jira = { enabled: false, host: "https://jira.example.com" };
  const legacy = workflowLibrary.schema.parse({});
  legacy.workflows[0].name = "Existing Default";
  const dispose = contribute({
    registerSettings: ({ id }: { id: string }) => ({
      read: async () => ({
        status: "ready", revision: "legacy-revision",
        values: id === "workflow-library" ? legacy : id === "agent-tools" ? { enabled } : { github: true, gitlab: true, jira },
      }),
    }),
    handle: (contract: { name: string }, fn: (input: unknown, context: unknown) => unknown) => registered.set(contract.name, fn),
    addHook: (event: string, fn: typeof openAgent) => {
      if (event === "agent.open.before") openAgent = fn;
    },
  } as unknown as PluginServerContext);
  t.after(async () => { await dispose?.(); });
  assert.ok(openAgent);
  const request: PluginSessionOpenRequest = {
    agentId: "user-agent", workspaceId: null, provider: "claude", cwd: home, title: null,
    purpose: "interactive", reason: "create", background: false, labels: {}, metadata: {},
    tools: [], env: {}, mcpServers: {},
  };
  assert.equal(await openAgent({ request: { ...request, background: true } }), undefined);
  assert.deepEqual((await openAgent({ request: { ...request, labels: { [workflowRunAgentLabel]: "true" } } }))?.tools.map(tool => tool.name), ["paseo_workflows_github", "paseo_workflows_gitlab"]);
  const injected = await openAgent({ request });
  assert.equal(injected?.tools.length, 8);
  jira.enabled = true;
  const workflowRequest = { ...request, labels: { [workflowRunAgentLabel]: "true" } };
  const references = await openAgent({ request: workflowRequest });
  assert.deepEqual(references?.tools.map(tool => tool.name), ["paseo_workflows_jira", "paseo_workflows_github", "paseo_workflows_gitlab"]);
  assert.equal((await openAgent({ request }))?.tools.length, 8, "Reference tools are only added to workflow agents.");
  const context = { paseo: {} } as PluginHandlerContext;
  const toolContext = {
    ...context,
    agent: { id: request.agentId, workspaceId: null, cwd: home, provider: "claude", title: null,
      parentAgentId: null, background: false, metadata: {} },
    signal: new AbortController().signal,
  } satisfies AgentToolContext;
  jira.enabled = false;
  const reference = references!.tools[0];
  const blocked = await reference.execute(reference.input.parse({ operation: "read", id: "PROJ-1" }), toolContext);
  assert.equal(blocked.isError, true, "Disabling an integration blocks tools already attached to agents.");
  const call = (name: string, input: unknown = {}) => {
    const tool = injected?.tools.find(item => item.name === `paseo_workflows_${name}`);
    assert.ok(tool, name);
    return tool.execute(tool.input.parse(input), toolContext);
  };
  assert.ok(injected?.tools.some(item => item.name === "paseo_workflows_manage_schedules"));

  const subscription = new AbortController();
  const snapshots: CatalogSnapshot[] = [];
  const observing = registered.get("catalog.watch")!({}, {
    ...context, signal: subscription.signal, push: async (snapshot: CatalogSnapshot) => { snapshots.push(snapshot); },
  });
  t.after(() => subscription.abort());
  async function waitFor<T>(read: () => T | undefined | Promise<T | undefined>) {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const value = await read();
      if (value !== undefined) return value;
      await pause(20);
    }
    throw new Error("Paseo did not update in time.");
  }
  await waitFor(() => snapshots[0]);
  const initial = (await call("read_catalog")).structuredContent as CatalogSnapshot;
  assert.equal(initial.values.workflows[0].name, "Existing Default");

  const repo = join(home, "repo");
  await mkdir(repo);
  const g = (...args: string[]) => git(repo, toolContext.signal, ...args);
  await g("init", "-b", "main");
  await g("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-m", "Fixture");
  const check = { id: "smoke-if", name: "Smoke check", enabled: true, allowFailure: false,
    before: ["setup"], after: [], command: { executable: process.execPath, args: ["-e", "console.log('hello from If')"], timeoutSeconds: 5 } };
  const step = { stage: "implement", enabled: false, agentId: "example-agent", before: [], after: [], commands: [] };
  const edited = await call("edit_catalog", { revision: initial.revision, operations: [
    { op: "upsert_skill", skill: { id: "example-skill", name: "Example skill", instructions: "Verify the change." } },
    { op: "upsert_agent", agent: { id: "example-agent", name: "Example agent", provider: "claude",
      mode: "", instructions: "", skills: ["example-skill"] } },
    { op: "upsert_hook", hook: { id: "setup", name: "Setup hook", enabled: true,
      command: { executable: process.execPath, args: ["-e", ""], timeoutSeconds: 5 } } },
    { op: "upsert_workflow", workflow: { id: "test-workflow", name: "Test workflow", kind: "default",
      enabled: true, rounds: 2, steps: [] } },
    { op: "upsert_step", workflowId: "test-workflow", step },
    { op: "upsert_if", workflowId: "test-workflow", check },
  ] });
  assert.equal(edited.isError, undefined, edited.text);
  const saved = edited.structuredContent as CatalogSnapshot;
  const broadcast = await waitFor(() => snapshots.find(snapshot => snapshot.revision === saved.revision));
  assert.deepEqual(broadcast.values.workflows.at(-1)?.steps[0].ifChecks, [check]);
  assert.match(await readFile(join(home, "plugin-data", "paseo-workflows", "catalog.json"), "utf8"), /example-skill/);
  await assert.rejects(async () => registered.get("catalog.save")!(initial, context), /library changed/);

  const broken = await call("edit_catalog", {
    revision: saved.revision, operations: [{ op: "delete_skill", id: "example-skill" }],
  });
  assert.equal(broken.isError, true);
  assert.equal(((await call("read_catalog")).structuredContent as CatalogSnapshot).revision, saved.revision);
  const target = { kind: "directory", path: repo };
  const trial = await call("execute_step", { workflowId: "test-workflow", check, target });
  assert.equal(trial.isError, undefined, trial.text);
  assert.match(JSON.stringify(trial.structuredContent), /hello from If/);

  const started = await call("start_run", {
    workflowId: "test-workflow", objective: "Smoke test from Paseo tools", checkoutMode: "current", target,
  });
  assert.equal(started.isError, undefined, started.text);
  const runId = (started.structuredContent as { id: string }).id;
  await waitFor(async () => {
    const run = await call("read_run", { runId });
    const state = (run.structuredContent as { selected: { phase: string } }).selected.phase;
    return state === "succeeded" ? state : undefined;
  });
  const changed: Catalog = { ...saved.values, skills: saved.values.skills.map(skill =>
    ({ ...skill, name: "Edited in the UI" })) };
  const manual = await registered.get("catalog.save")!({ revision: saved.revision, values: changed }, context) as CatalogSnapshot;
  assert.equal(((await call("read_catalog")).structuredContent as CatalogSnapshot).revision, manual.revision);
  const waiting = await call("edit_catalog", { revision: manual.revision, operations: [
    { op: "upsert_step", workflowId: "test-workflow", step: { stage: "check", enabled: true,
      agentId: null, before: [], after: [], commands: [
        { executable: process.execPath, args: ["-e", "setTimeout(() => {}, 30000)"], timeoutSeconds: 35 },
      ] } },
  ] });
  assert.equal(waiting.isError, undefined, waiting.text);
  const second = await call("start_run", { workflowId: "test-workflow", objective: "Test stop from chat", checkoutMode: "current", target });
  assert.equal(second.isError, undefined, second.text);
  const secondId = (second.structuredContent as { id: string }).id;
  const stopped = await call("stop_run", { runId: secondId });
  assert.equal(stopped.isError, undefined, stopped.text);
  await waitFor(async () => {
    const run = await call("read_run", { runId: secondId });
    const state = (run.structuredContent as { selected: { phase: string } }).selected.phase;
    return state === "cancelled" ? state : undefined;
  });
  enabled = false;
  assert.equal((await call("read_catalog")).isError, true);
  assert.equal(await openAgent({ request }), undefined);
  subscription.abort();
  await observing;
});
