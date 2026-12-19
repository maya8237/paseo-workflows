import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { z } from "zod";
import type { AgentToolContext, PluginHandlerContext, PluginServerContext, PluginSessionOpenRequest } from "@getpaseo/plugin/server";
import contribute from "../index.server";
import { workflowLibrary, type Catalog } from "../shared/builder";
import { workflowRunAgentLabel, type CatalogSnapshot } from "../shared/catalog";
import { git } from "../server/git";
import { configurationRead, type Configuration } from "../shared/plugin-info";

test("Paseo tools share the editor catalog, enforce revisions, and run the saved workflow", async t => {
  const home = await mkdtemp(join(tmpdir(), "paseo-catalog-"));
  const previousEnvironment = process.env;
  const secret = "test-credential-value-must-never-appear-in-discovery";
  process.env = { ...process.env, PASEO_HOME: home, GH_TOKEN: secret, GITLAB_TOKEN: secret };
  t.after(async () => {
    process.env = previousEnvironment;
    await rm(home, { force: true, recursive: true });
  });

  const registered = new Map<string, (input: unknown, context: unknown) => unknown>();
  let openAgent: ((input: { request: PluginSessionOpenRequest }) => Promise<PluginSessionOpenRequest | undefined>) | undefined;
  let enabled = true;
  const legacy = workflowLibrary.schema.parse({});
  legacy.workflows[0].name = "Existing Default";
  const dispose = contribute({
    registerSettings: ({ id }: { id: string }) => ({
      read: async () => ({
        status: "ready", revision: "legacy-revision",
        values: id === "workflow-library" ? legacy : id === "agent-tools" ? { enabled }
          : id === "worktrees" ? { globalDirectory: "", projects: [] } : { github: true, gitlab: true },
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
    capabilities: { tools: true, disabledTools: [], appendSystemPrompt: true, mcpServers: true },
    tools: [], env: {}, mcpServers: {}, appendSystemPrompt: ["Existing provider instructions"],
  };
  assert.equal(await openAgent({ request: { ...request, background: true } }), undefined);
  assert.equal(await openAgent({ request: { ...request, purpose: "history" } }), undefined);
  const nativeMcp = { reference: { type: "stdio" as const, command: "configured-provider-mcp", args: [] } };
  assert.equal(await openAgent({ request: { ...request, mcpServers: nativeMcp, labels: { [workflowRunAgentLabel]: "true" } } }), undefined,
    "Workflow agents keep their native MCP configuration without plugin reference adapters.");
  const injected = await openAgent({ request: { ...request, mcpServers: nativeMcp } });
  assert.equal(injected?.tools.length, 13);
  const unavailable = await openAgent({ request: { ...request, capabilities: {
    ...request.capabilities, tools: false, appendSystemPrompt: false,
  } } });
  assert.deepEqual(unavailable?.tools, [], "Unsupported provider tools are not attached.");
  assert.deepEqual(unavailable?.appendSystemPrompt, request.appendSystemPrompt,
    "Unsupported system prompt additions are not attached.");
  assert.equal(injected?.appendSystemPrompt?.[0], "Existing provider instructions");
  assert.match(injected?.appendSystemPrompt?.at(-1) ?? "", /read_configuration/);
  assert.deepEqual(request.appendSystemPrompt, ["Existing provider instructions"], "Original instructions stay untouched");
  assert.deepEqual(injected?.mcpServers, nativeMcp, "Management tools must preserve configured provider MCP servers.");
  assert.deepEqual(request.tools, [], "The original request is not mutated.");
  for (const tool of injected!.tools) {
    const schema = z.toJSONSchema(tool.input);
    assert.equal(schema.type, "object", tool.name);
    assert.equal(schema.oneOf, undefined, `${tool.name} has a root union`);
    assert.equal(schema.anyOf, undefined, `${tool.name} has a root union`);
  }
  const context = { paseo: {} } as PluginHandlerContext;
  const toolContext = {
    ...context,
    agent: { id: request.agentId, workspaceId: null, cwd: home, provider: "claude", title: null,
      parentAgentId: null, background: false, metadata: {} },
    signal: new AbortController().signal,
    notifications: { send: async () => ({ status: "sent" as const, notificationId: "test-notification" }) },
  } satisfies AgentToolContext;
  const call = (name: string, input: unknown = {}) => {
    const tool = injected?.tools.find(item => item.name === `paseo_workflows_${name}`);
    assert.ok(tool, name);
    return tool.execute(tool.input.parse(input), toolContext);
  };
  assert.ok(injected?.tools.some(item => item.name === "paseo_workflows_manage_schedules"));
  const configurationResult = await call("read_configuration");
  assert.equal(configurationResult.isError, undefined, configurationResult.text);
  const configuration = configurationRead.output.parse(configurationResult.structuredContent);
  assert.deepEqual(configuration.tools.map(tool => tool.name), injected!.tools.map(tool => tool.name));
  assert.ok(configuration.tools.every(tool => tool.enabled && tool.scope === "interactive management chat"));
  for (const tool of injected!.tools) {
    assert.deepEqual(configuration.tools.find(item => item.name === tool.name)?.inputSchema, z.toJSONSchema(tool.input));
  }
  assert.deepEqual(configuration.credentials, { github: true, gitlab: true });
  assert.ok(!JSON.stringify(configuration).includes(secret), "Discovery must never return credential values.");
  assert.deepEqual(configuration.settings.find(item => item.id === "integrations")?.values, { github: true, gitlab: true });
  const appearance = configuration.settings.find(item => item.id === "appearance");
  assert.equal(appearance?.scope, "device");
  assert.equal(appearance?.status, "device-only");
  assert.equal(appearance?.values, undefined);
  assert.match(configuration.guide, /settings to server tools as read-only/);
  assert.match(configuration.guide, /Device appearance is not readable/);
  assert.match(configuration.guide, /MCP tools configured in the selected Codex\/Claude provider/);
  assert.deepEqual(configuration.schedules, []);
  assert.ok(registered.has("configuration.read"));
  const scheduleTool = injected!.tools.find(item => item.name === "paseo_workflows_manage_schedules")!;
  for (const input of [{}, { op: "save" }, { op: "delete" }, { op: "set_enabled", scheduleId: "sample" }, { op: "set_enabled", enabled: false }]) {
    assert.equal(scheduleTool.input.safeParse(input).success, false, JSON.stringify(input));
  }
  assert.equal(scheduleTool.input.safeParse({ op: "set_enabled", scheduleId: "sample", enabled: false }).success, true);
  const listedSchedules = await call("manage_schedules", { op: "list" });
  assert.deepEqual(listedSchedules.structuredContent, { schedules: [] });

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
  const catalogRead = (await call("read_catalog")).structuredContent as CatalogSnapshot & { templates: CatalogSnapshot["values"]["workflows"] };
  const initial = catalogRead;
  const fetchStarter = catalogRead.templates.find(item => item.name === "Default with Fetch");
  assert.ok(fetchStarter);
  assert.deepEqual(fetchStarter.steps.map(item => item.stage), ["fetch", "call"]);
  assert.equal(fetchStarter.steps[0].agentId, "fetcher");
  assert.equal(fetchStarter.steps[1].targetWorkflowId, "default");
  assert.equal(fetchStarter.inputs?.find(input => input.id === "item")?.required, true);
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
    { op: "upsert_custom_node", node: { id: "inspect", name: "Inspect", description: "Reusable inspection",
      step: { stage: "custom", enabled: true, agentId: "example-agent", before: ["setup"], after: [], commands: [] } } },
    { op: "upsert_workflow", workflow: { id: "test-workflow", name: "Test workflow", kind: "default",
      enabled: true, rounds: 2, steps: [] } },
    { op: "upsert_step", workflowId: "test-workflow", step },
    { op: "upsert_if", workflowId: "test-workflow", check },
  ] });
  assert.equal(edited.isError, undefined, edited.text);
  const saved = edited.structuredContent as CatalogSnapshot;
  assert.equal(saved.values.customNodes[0].step.agentId, "example-agent");
  const broadcast = await waitFor(() => snapshots.find(snapshot => snapshot.revision === saved.revision));
  assert.deepEqual(broadcast.values.workflows.at(-1)?.steps[0].ifChecks, [check]);
  assert.match(await readFile(join(home, "plugin-data", "paseo-workflows", "catalog.json"), "utf8"), /example-skill/);
  await assert.rejects(async () => registered.get("catalog.save")!(initial, context), /library changed/);

  const renamed = await call("edit_catalog", { revision: saved.revision, operations: [
    { op: "upsert_workflow", workflow: { ...saved.values.workflows.find(item => item.id === "test-workflow")!, name: "Renamed workflow" } },
  ] });
  assert.equal(renamed.isError, undefined, renamed.text);
  const history = await call("catalog_history", { operation: "list", workflowId: "test-workflow" });
  const versions = (history.structuredContent as { versions: { revision: string; workflow: { name: string } }[] }).versions;
  const version = versions.find(item => item.workflow.name === "Test workflow");
  assert.ok(version);
  const historyTool = injected!.tools.find(item => item.name === "paseo_workflows_catalog_history")!;
  assert.equal(historyTool.input.safeParse({ operation: "restore", workflowId: "test-workflow" }).success, false);
  const staleRestore = await call("catalog_history", { operation: "restore", workflowId: "test-workflow", revision: saved.revision, version: version.revision });
  assert.equal(staleRestore.isError, true, "History restore rejects stale catalog revisions.");
  const restored = await call("catalog_history", { operation: "restore", workflowId: "test-workflow",
    revision: (renamed.structuredContent as CatalogSnapshot).revision, version: version.revision });
  assert.equal(restored.isError, undefined, restored.text);
  const active = restored.structuredContent as CatalogSnapshot;
  assert.equal(active.values.workflows.find(item => item.id === "test-workflow")?.name, "Test workflow");

  const broken = await call("edit_catalog", {
    revision: active.revision, operations: [{ op: "delete_skill", id: "example-skill" }],
  });
  assert.equal(broken.isError, true);
  assert.equal(((await call("read_catalog")).structuredContent as CatalogSnapshot).revision, active.revision);
  const editTool = injected!.tools.find(item => item.name === "paseo_workflows_edit_catalog")!;
  assert.equal(editTool.input.safeParse({ revision: active.revision,
    operations: [{ op: "delete_skill", id: "example-skill" }] }).success, true);
  assert.equal(editTool.input.safeParse({ revision: active.revision,
    operations: [{ op: "delete_skill", skillId: "example-skill" }] }).success, false);
  const deleteUnusedSkill = await call("edit_catalog", { revision: active.revision, operations: [
    { op: "upsert_agent", agent: { ...active.values.agents.find(item => item.id === "example-agent")!, skills: [] } },
    { op: "delete_skill", id: "example-skill" },
  ] });
  assert.equal(deleteUnusedSkill.isError, undefined, deleteUnusedSkill.text);
  const afterDelete = deleteUnusedSkill.structuredContent as CatalogSnapshot;
  assert.equal(afterDelete.values.skills.some(item => item.id === "example-skill"), false);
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
  const changed: Catalog = { ...afterDelete.values, skills: afterDelete.values.skills.map(skill =>
    ({ ...skill, name: "Edited in the UI" })) };
  const manual = await registered.get("catalog.save")!({ revision: afterDelete.revision, values: changed }, context) as CatalogSnapshot;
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
  assert.equal((await call("read_configuration")).isError, true, "Disabling management also revokes previously attached discovery tools.");
  const disabledConfiguration = await registered.get("configuration.read")!({}, context) as Configuration;
  assert.ok(disabledConfiguration.tools.every(tool => !tool.enabled), "The settings UI can still inspect disabled tool metadata.");
  assert.equal(await openAgent({ request }), undefined);
  subscription.abort();
  await observing;
});
