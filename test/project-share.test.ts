import assert from "node:assert/strict";
import { test } from "node:test";
import { defaultAgents, template, workflowLibrary } from "../shared/builder";
import { catalogForProject } from "../shared/project-config";
import { exportWorkflow, importWorkflow } from "../shared/share";
import { migrateWorkflowGraph } from "../shared/graph";

test("project configuration changes checks and agent settings only for that project", () => {
  const workflow = template("default", "repo", "Default");
  const catalog = workflowLibrary.schema.parse({ workflows: [workflow], agents: defaultAgents,
    projectConfigs: [{ projectId: "repo-a", agents: [{ ...defaultAgents[1], instructions: "Use repo A conventions" }],
      checks: [{ workflowId: "repo", nodeId: "check", commands: [
        { executable: "npm", args: ["run", "lint"], timeoutSeconds: 120 },
      ] }] }],
  });
  const local = catalogForProject(catalog, "repo-a");
  assert.equal(local.agents.find(item => item.id === "implementer")?.instructions, "Use repo A conventions");
  assert.deepEqual(local.workflows[0].steps.find(item => item.stage === "check")?.commands[0]?.args, ["run", "lint"]);
  assert.equal(catalogForProject(catalog, "repo-b"), catalog);
  assert.equal(catalog.workflows[0].steps.find(item => item.stage === "check")?.commands.length, 0);
});

test("project check commands follow a graph node's stable ID", () => {
  const workflow = migrateWorkflowGraph(template("default", "repo", "Default"));
  const nodeId = workflow.graph!.nodes.find(node => node.step.stage === "check")!.id;
  const catalog = workflowLibrary.schema.parse({ workflows: [workflow], agents: defaultAgents,
    projectConfigs: [{ projectId: "repo-b", agents: [], checks: [{ workflowId: "repo", nodeId,
      commands: [{ executable: "pnpm", args: ["lint"], timeoutSeconds: 90 }] }] }],
  });
  const local = catalogForProject(catalog, "repo-b");
  assert.equal(local.workflows[0].graph?.nodes.find(node => node.id === nodeId)?.step.commands[0].executable, "pnpm");
  assert.equal(catalog.workflows[0].graph?.nodes.find(node => node.id === nodeId)?.step.commands.length, 0);
});

test("sharing includes called workflows and remaps conflicting dependencies on import", () => {
  const parent = template("fetch-default", "fetch-default", "Default with Fetch");
  const child = template("empty", "default", "Default");
  const source = workflowLibrary.schema.parse({ workflows: [parent, child], agents: defaultAgents });
  const bundle = exportWorkflow(source, parent.id);
  const imported = importWorkflow(source, bundle);
  assert.equal(imported.catalog.workflows.length, 4);
  const copy = imported.catalog.workflows.find(item => item.id === imported.rootId)!;
  assert.equal(copy.projectId, undefined);
  const call = copy.steps.find(item => item.stage === "call")!;
  assert.ok(call.targetWorkflowId?.startsWith("default-copy-"));
  assert.equal(imported.catalog.workflows.find(item => item.id === call.targetWorkflowId)?.name, "Default");
  assert.ok(copy.steps.find(item => item.stage === "fetch")?.agentId?.startsWith("fetcher-copy-"));
});
