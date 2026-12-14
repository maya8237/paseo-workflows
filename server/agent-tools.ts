import { defineAgentTool, type AgentToolContext, type AgentToolResult, type PluginHandlerContext } from "@getpaseo/plugin/server";
import { providerLibraryRead } from "../shared/provider-library";
import { readProviderLibrary } from "./provider-library";
import { z } from "zod";
import { agent, customNode, graphNode, workflowGraph, commandStages, hook, ifCheck, skill, stages, step, template, workflow, workflowNodes, projectConfig, catalogIssue, type Catalog, type Workflow } from "../shared/builder";
import { exportWorkflow, importWorkflow } from "../shared/share";
import type { Configuration } from "../shared/plugin-info";
import type { CatalogSnapshot } from "../shared/catalog";
import { executeStep, read, runInput, stop, type RunInput, type Status } from "../shared/workflow";
import type { createWorkflowRuns } from "./runs";
import { scheduleDraft, type Schedule, type ScheduleDraft } from "../shared/schedules";

const id = workflow.shape.id;
const op = z.discriminatedUnion("op", [
  z.object({ op: z.literal("upsert_workflow"), workflow }),
  z.object({ op: z.literal("delete_workflow"), id }),
  z.object({ op: z.literal("upsert_agent"), agent }),
  z.object({ op: z.literal("delete_agent"), id }),
  z.object({ op: z.literal("upsert_skill"), skill }),
  z.object({ op: z.literal("delete_skill"), id }),
  z.object({ op: z.literal("upsert_hook"), hook }),
  z.object({ op: z.literal("delete_hook"), id }),
  z.object({ op: z.literal("upsert_custom_node"), node: customNode }),
  z.object({ op: z.literal("delete_custom_node"), id }),
  z.object({ op: z.literal("upsert_project_config"), config: projectConfig }),
  z.object({ op: z.literal("delete_project_config"), projectId: z.string().min(1) }),
  z.object({ op: z.literal("upsert_node"), workflowId: id, node: graphNode }),
  z.object({ op: z.literal("delete_node"), workflowId: id, id }),
  z.object({ op: z.literal("set_graph"), workflowId: id, graph: workflowGraph }),
  z.object({ op: z.literal("upsert_step"), workflowId: id, step }),
  z.object({ op: z.literal("delete_step"), workflowId: id, stage: z.enum(stages) }),
  z.object({ op: z.literal("upsert_if"), workflowId: id, nodeId: id.optional(), check: ifCheck }),
  z.object({ op: z.literal("delete_if"), workflowId: id, nodeId: id.optional(), id }),
]);
const editInput = z.object({
  revision: z.string().min(1).max(128).describe("Revision returned by the catalog tool."),
  operations: z.array(op).min(1).max(100),
});
const launchInput = runInput.extend({
  target: runInput.shape.target.optional().describe("Defaults to the calling agent's Paseo workspace."),
  objective: runInput.shape.objective.default("").describe("The task for a Default workflow."),
  remote: runInput.shape.remote.default("origin"),
  jobs: runInput.shape.jobs.default([]),
  waitMinutes: runInput.shape.waitMinutes.default(30),
});
const stepInput = executeStep.input.extend({ target: runInput.shape.target.optional() });

type ToolDeps = {
  catalog: {
    read(): Promise<CatalogSnapshot>;
    update(revision: string, edit: (catalog: Catalog) => Catalog): Promise<CatalogSnapshot>;
    versions(workflowId: string): Promise<{ revision: string; savedAt: number; workflow: Workflow | null }[]>;
    restore(revision: string, version: string, workflowId: string): Promise<CatalogSnapshot>;
  };
  runs: Pick<ReturnType<typeof createWorkflowRuns>, "read" | "stop" | "executeStep">;
  startRun(input: RunInput, context: PluginHandlerContext): Promise<Status>;
  resumeRun(runId: string, context: PluginHandlerContext): Promise<Status>;
  enabled(): Promise<boolean>;
  readConfiguration(): Promise<Configuration>;
  schedules: {
    list(): Promise<Schedule[]>;
    save(draft: ScheduleDraft): Promise<{ schedules: Schedule[]; saved: Schedule }>;
    delete(id: string): Promise<Schedule[]>;
    setEnabled(id: string, enabled: boolean): Promise<Schedule[]>;
    setContext(context: PluginHandlerContext): void;
  };
};

function upsert<Item, Key>(items: Item[], value: Item, keyOf: (item: Item) => Key) {
  const key = keyOf(value);
  return items.some(item => keyOf(item) === key)
    ? items.map(item => keyOf(item) === key ? value : item)
    : [...items, value];
}

function remove<Item, Key>(items: Item[], key: Key, keyOf: (item: Item) => Key, label: string) {
  const remaining = items.filter(item => keyOf(item) !== key);
  if (remaining.length === items.length) throw new Error(`Unknown ${label} "${key}".`);
  return remaining;
}

const entryId = (item: { id: string }) => item.id;
const stepStage = (item: { stage: string }) => item.stage;

function normalize(workflow: Workflow): Workflow {
  if (workflow.graph) return workflow;
  const { ordered } = workflowNodes(workflow);
  const valid = new Set(ordered.map(item => item.stage));
  const unsupported = workflow.steps.find(item => !valid.has(item.stage));
  if (unsupported) throw new Error(`The "${unsupported.stage}" stage is not available in a ${workflow.kind} workflow.`);
  if (ordered.length !== workflow.steps.length) throw new Error(`"${workflow.id}" contains duplicate stages.`);
  for (const item of ordered) {
    if (item.targetWorkflowId && item.stage !== "call") throw new Error("Only the call stage accepts a workflow target.");
    if (item.ifChecks?.length && item.stage !== "implement") throw new Error("If checks belong to the implement stage.");
    if (item.commands.length && !commandStages.has(item.stage)) {
      throw new Error(`The "${item.stage}" stage does not accept commands. Use a hook or a check stage.`);
    }
  }
  return { ...workflow, steps: ordered };
}

function changeWorkflow(catalog: Catalog, id: string, edit: (workflow: Workflow) => Workflow): Catalog {
  const existing = catalog.workflows.find(item => item.id === id);
  if (!existing) throw new Error(`Unknown workflow "${id}".`);
  return { ...catalog, workflows: upsert(catalog.workflows, normalize(edit(existing)), entryId) };
}

function applyOperation(catalog: Catalog, change: z.infer<typeof op>): Catalog {
  switch (change.op) {
    case "upsert_workflow": return { ...catalog, workflows: upsert(catalog.workflows, normalize(change.workflow), entryId) };
    case "delete_workflow": return { ...catalog, workflows: remove(catalog.workflows, change.id, entryId, "workflow") };
    case "upsert_agent": return { ...catalog, agents: upsert(catalog.agents, change.agent, entryId) };
    case "delete_agent": return { ...catalog, agents: remove(catalog.agents, change.id, entryId, "agent") };
    case "upsert_skill": return { ...catalog, skills: upsert(catalog.skills, change.skill, entryId) };
    case "delete_skill": return { ...catalog, skills: remove(catalog.skills, change.id, entryId, "skill") };
    case "upsert_hook": return { ...catalog, hooks: upsert(catalog.hooks, change.hook, entryId) };
    case "delete_hook": return { ...catalog, hooks: remove(catalog.hooks, change.id, entryId, "hook") };
    case "upsert_custom_node": return { ...catalog, customNodes: upsert(catalog.customNodes, change.node, entryId) };
    case "delete_custom_node": return { ...catalog, customNodes: remove(catalog.customNodes, change.id, entryId, "custom node") };
    case "upsert_project_config": return { ...catalog, projectConfigs: upsert(catalog.projectConfigs, change.config, item => item.projectId) };
    case "delete_project_config": return { ...catalog, projectConfigs: remove(catalog.projectConfigs, change.projectId, item => item.projectId, "project configuration") };
    case "set_graph": return changeWorkflow(catalog, change.workflowId, workflow => ({ ...workflow, graph: change.graph }));
    case "upsert_node": return changeWorkflow(catalog, change.workflowId, workflow => {
      if (!workflow.graph) throw new Error("Use set_graph to define nodes before editing them individually.");
      return { ...workflow, graph: { ...workflow.graph, nodes: upsert(workflow.graph.nodes, change.node, entryId) } };
    });
    case "delete_node": return changeWorkflow(catalog, change.workflowId, workflow => {
      if (!workflow.graph) throw new Error("This workflow does not use graph nodes.");
      return { ...workflow, graph: { ...workflow.graph, nodes: remove(workflow.graph.nodes, change.id, entryId, "node") } };
    });
    case "upsert_step": return changeWorkflow(catalog, change.workflowId, workflow => {
      if (workflow.graph) throw new Error("Use upsert_node to edit a graph node by ID.");
      return { ...workflow, steps: upsert(workflow.steps, change.step, stepStage) };
    });
    case "delete_step": return changeWorkflow(catalog, change.workflowId, workflow => {
      if (workflow.graph) throw new Error("Use delete_node to edit a graph node by ID.");
      return { ...workflow, steps: remove(workflow.steps, change.stage, stepStage, "stage") };
    });
    case "upsert_if":
    case "delete_if": return changeWorkflow(catalog, change.workflowId, workflow => {
      const target = workflow.graph?.nodes.find(node => node.id === change.nodeId && node.kind === "step" && node.step.stage === "implement");
      if (workflow.graph && !target) throw new Error("Choose an Implement nodeId for graph If checks.");
      const implement = target?.step ?? workflowNodes(workflow).get("implement");
      if (!implement) throw new Error(`Workflow "${workflow.id}" needs an implement stage for If checks.`);
      const checks = implement.ifChecks ?? [];
      const ifChecks = change.op === "upsert_if"
        ? upsert(checks, change.check, entryId)
        : remove(checks, change.id, entryId, "If check");
      return workflow.graph ? { ...workflow, graph: { ...workflow.graph, nodes: workflow.graph.nodes.map(node => node.id === target!.id
        ? { ...node, step: { ...node.step, ifChecks } } : node) } } : { ...workflow, steps: upsert(workflow.steps, { ...implement, ifChecks }, stepStage) };
    });
  }
}

function resolveTarget(target: RunInput["target"] | undefined, workspaceId: string | null): RunInput["target"] {
  if (target) return target;
  if (workspaceId) return { kind: "workspace", workspaceId };
  throw new Error("Choose an explicit project or directory. This agent has no Paseo workspace.");
}

export function workflowTools(deps: ToolDeps) {
  const tool = <Input extends z.ZodType>(
    name: string, description: string, input: Input,
    execute: (input: z.output<Input>, context: AgentToolContext) => Promise<AgentToolResult> | AgentToolResult,
  ) => defineAgentTool({
    name: `paseo_workflows_${name}`, description, input,
    async execute(input, context) {
      try {
        context.signal.throwIfAborted();
        if (!await deps.enabled()) throw new Error("Paseo Workflows tools are disabled on this host.");
        context.signal.throwIfAborted();
        return await execute(input, context);
      } catch (error) {
        return { isError: true, text: error instanceof Error ? error.message : String(error) };
      }
    },
  });

  return [
    tool("read_configuration", "Discover all plugin tools and exact input schemas, integrations and credential status, settings scopes and locations, schedules, workflow inputs, history, delivery behavior, provider MCP usage, and limitations. Read this first when managing the plugin. Settings are read-only through the installed server SDK; edit them in Plugin Settings.",
      z.object({}), async () => ({ structuredContent: await deps.readConfiguration() })),
    tool("catalog_history", "List or restore saved workflow versions. Restore requires the current catalog revision and a historical version revision. Referenced agents/skills/hooks must still exist.",
      z.object({ operation: z.enum(["list", "restore"]), workflowId: id,
        revision: z.string().min(1).optional(), version: z.string().min(1).optional() })
        .refine(value => value.operation !== "restore" || Boolean(value.revision && value.version), "Restore requires revision and version."),
      async input => input.operation === "list" ? { structuredContent: { versions: await deps.catalog.versions(input.workflowId) } }
        : { structuredContent: await deps.catalog.restore(input.revision!, input.version!, input.workflowId) }),
    tool("read_catalog", "Read the full workflow catalog and its revision before editing. Includes run inputs, project configurations, reusable custom nodes, agents, skills, hooks, and workflow graphs. For integrations/settings/schedules/tool schemas, read_configuration first.",
      z.object({}), async () => ({
        structuredContent: {
          ...await deps.catalog.read(),
          templates: [
            template("empty", "my-workflow", "Empty"),
            template("default", "my-workflow", "Default"),
            template("fetch-default", "my-workflow", "Default with Fetch"),
            template("git", "my-workflow", "Git Repair"),
          ],
        },
      })),
    tool("export_workflow", "Export a workflow and its called workflows, agents, skills, and hooks as a portable bundle.",
      z.object({ workflowId: id }), async ({ workflowId }) => {
        const saved = await deps.catalog.read();
        return { text: exportWorkflow(saved.values, workflowId) };
      }),
    tool("import_workflow", "Import a shared workflow bundle. Conflicting IDs are copied; project scope is cleared. Requires the current catalog revision.",
      z.object({ revision: z.string().min(1), bundle: z.string().min(1) }), async ({ revision, bundle }) => {
        let rootId = "";
        const saved = await deps.catalog.update(revision, catalog => {
          const imported = importWorkflow(catalog, bundle);
          const issue = catalogIssue(imported.catalog);
          if (issue) throw new Error(issue);
          rootId = imported.rootId;
          return imported.catalog;
        });
        return { text: `Imported workflow ${rootId}.`, structuredContent: saved };
      }),
    tool("edit_catalog", "Apply ordered edits atomically to saved workflows, agents, skills, hooks, stages, or Implement If checks. Graph workflows use set_graph/upsert_node/delete_node with unique node IDs and explicit next/failure connections; If edits require an Implement nodeId. Legacy step edits use stage IDs. Upserts replace the record at its stable ID or stage. Include the current revision and any referenced records in the same edit.",
      editInput, async ({ revision, operations }, { signal }) => {
        const saved = await deps.catalog.update(revision, catalog => {
          signal.throwIfAborted();
          return operations.reduce(applyOperation, catalog);
        });
        return { text: `Saved ${operations.length} catalog edit(s).`, structuredContent: saved };
      }),
    tool("start_run", "Start a saved workflow in the current workspace or an explicit target. Defaults to a new worktree. Returns a run ID to follow or stop.",
      launchInput, async ({ target, ...input }, { agent, paseo }) => {
        const started = await deps.startRun({ ...input, target: resolveTarget(target, agent.workspaceId) }, { paseo });
        return { text: `Started workflow run ${started.id}.`, structuredContent: started };
      }),
    tool("read_run", "List workflow runs and read the selected run's status, logs, and agents. Provide a run ID to read a particular run.",
      read.input, async ({ runId }) => {
        const feed = await deps.runs.read(runId);
        if (runId && feed.selected?.id !== runId) throw new Error(`Unknown workflow run "${runId}".`);
        return { structuredContent: feed };
      }),
    tool("stop_run", "Stop a workflow run by the ID returned when it started.", stop.input, ({ runId }) => {
      const stopped = deps.runs.stop(runId);
      return { text: `Workflow run ${runId} is ${stopped.phase}.`, structuredContent: stopped };
    }),
    tool("resume_run", "Resume a cancelled workflow from its saved checkpoint in its original checkout.",
      stop.input, async ({ runId }, { paseo }) => {
        const resumed = await deps.resumeRun(runId, { paseo });
        return { text: `Resumed workflow run ${resumed.id}.`, structuredContent: resumed };
      }),
    tool("manage_schedules", "Read, create, edit, enable, pause, or delete one-time and recurring workflow schedules. Each scheduled run uses its saved workflow, explicit target, and task.",
      z.object({ op: z.enum(["list", "save", "delete", "set_enabled"]), schedule: scheduleDraft.optional(),
        scheduleId: z.string().min(1).optional(), enabled: z.boolean().optional() })
        .refine(value => value.op === "list" || (value.op === "save" ? Boolean(value.schedule)
          : Boolean(value.scheduleId) && (value.op !== "set_enabled" || value.enabled !== undefined)),
        "Save requires schedule; delete requires scheduleId; set_enabled requires scheduleId and enabled."), async (input, { paseo }) => {
        deps.schedules.setContext({ paseo });
        if (input.op === "list") return { structuredContent: { schedules: await deps.schedules.list() } };
        if (input.op === "save") return { text: "Saved workflow schedule.", structuredContent: await deps.schedules.save(input.schedule!) };
        if (input.op === "delete") return { text: "Deleted workflow schedule.", structuredContent: { schedules: await deps.schedules.delete(input.scheduleId!) } };
        return { text: `${input.enabled ? "Enabled" : "Paused"} workflow schedule.`, structuredContent: { schedules: await deps.schedules.setEnabled(input.scheduleId!, input.enabled!) } };
      }),
    tool("read_provider_library", "Discover configured Claude/Codex skills, agents, and native hooks from standard host files. Optional absolute cwd includes inherited project definitions. Read-only; does not execute hooks or restart sessions. Returns sources, definitions and warnings, not a complete live provider inventory.",
      providerLibraryRead.input, async ({ cwd }) => ({ structuredContent: await readProviderLibrary(cwd) })),
    tool("execute_step", "Execute an Implement If check and its selected hooks in a temporary Git checkout. Returns pass/fail and output. The target defaults to the current workspace.",
      stepInput, async ({ target, ...input }, { agent, paseo, signal }) => {
        const { values } = await deps.catalog.read();
        const result = await deps.runs.executeStep({ ...input, target: resolveTarget(target, agent.workspaceId) }, values, { paseo }, signal);
        return { text: result.passed ? "The If check passed." : "The If check failed.", structuredContent: result };
      }),
  ];
}
