import assert from "node:assert/strict";
import { test } from "node:test";
import { catalogIssue, defaultAgents, template, workflowLibrary } from "../shared/builder";
import { catalogForProject, projectVariables } from "../shared/project-config";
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

test("project variables and full workflow settings apply only to their project", () => {
  const shared = template("default", "repo", "Default");
  const projectWorkflow = { ...shared, rounds: 2, requirePushApproval: false,
    inputs: [{ id: "ticket", name: "Ticket", required: true }],
    steps: shared.steps.map(step => step.stage === "implement" ? { ...step,
      instructions: "Implement for {{project.team}}" } : step.stage === "check" ? { ...step,
        commands: [{ executable: "{{project.packageManager}}", args: ["run", "{{project.lintScript}}"], timeoutSeconds: 90 }] }
      : step) };
  const catalog = workflowLibrary.schema.parse({ workflows: [shared], agents: defaultAgents,
    skills: [{ id: "style", name: "Style", instructions: "Follow {{project.team}} style" }],
    projectConfigs: [{ projectId: "repo-a", variables: { team: "Payments", packageManager: "pnpm", lintScript: "lint" },
      agents: [{ ...defaultAgents[1], instructions: "Use {{project.team}} conventions", skills: ["style"] }],
      workflows: [projectWorkflow] }],
  });
  assert.equal(catalogIssue(catalog), undefined);
  const local = catalogForProject(catalog, "repo-a");
  assert.equal(local.workflows[0].rounds, 2);
  assert.equal(local.workflows[0].requirePushApproval, false);
  assert.equal(local.workflows[0].inputs?.[0].id, "ticket");
  assert.equal(local.workflows[0].steps.find(item => item.stage === "implement")?.instructions, "Implement for Payments");
  assert.deepEqual(local.workflows[0].steps.find(item => item.stage === "check")?.commands[0].args, ["run", "lint"]);
  assert.equal(local.agents.find(item => item.id === "implementer")?.instructions, "Use Payments conventions");
  assert.deepEqual(local.agents.find(item => item.id === "implementer")?.skills, ["style"]);
  assert.equal(local.skills[0].instructions, "Follow Payments style");
  assert.deepEqual(projectVariables(catalog, "repo-a"), { team: "Payments", packageManager: "pnpm", lintScript: "lint" });
  assert.equal(catalogForProject(catalog, "repo-b"), catalog);
  assert.equal(catalog.workflows[0].rounds, 5);
});

test("project skill, hook, and reusable node settings apply only to that project", () => {
  const workflow = template("empty", "example", "Example");
  const sharedSkill = { id: "style", name: "Style", instructions: "Use shared style" };
  const sharedHook = { id: "lint", name: "Lint", enabled: true,
    command: { executable: "npm", args: ["run", "lint"], timeoutSeconds: 120 } };
  const sharedNode = { id: "inspect", name: "Inspect", step: { stage: "custom" as const,
    enabled: true, agentId: "reviewer", before: ["lint"], after: [], commands: [], instructions: "Shared check" } };
  const catalog = workflowLibrary.schema.parse({ workflows: [workflow], agents: defaultAgents,
    skills: [sharedSkill], hooks: [sharedHook], customNodes: [sharedNode], projectConfigs: [{
      projectId: "repo-a", variables: { manager: "pnpm" },
      skills: [{ ...sharedSkill, instructions: "Use project style" }],
      hooks: [{ ...sharedHook, command: { ...sharedHook.command, executable: "{{project.manager}}" } }],
      customNodes: [{ ...sharedNode, step: { ...sharedNode.step, instructions: "Project check" } }],
    }] });
  assert.equal(catalogIssue(catalog), undefined);
  const local = catalogForProject(catalog, "repo-a");
  assert.equal(local.skills[0].instructions, "Use project style");
  assert.equal(local.hooks[0].command.executable, "pnpm");
  assert.equal(local.customNodes[0].step.instructions, "Project check");
  assert.equal(catalogForProject(catalog, "repo-b"), catalog);
  assert.equal(catalog.hooks[0].command.executable, "npm");
});

test("project workflow overrides reject broken references", () => {
  const shared = template("default", "repo", "Default");
  assert.throws(() => workflowLibrary.schema.parse({ workflows: [shared], agents: defaultAgents,
    projectConfigs: [{ projectId: "repo-a", workflows: [{ ...shared,
      steps: shared.steps.map(step => step.stage === "implement" ? { ...step, agentId: "missing" } : step) }] }] }),
  /Project repo-a:.*missing agent/);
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

test("sharing carries reusable custom node definitions and their agent dependencies", () => {
  const flow = template("empty", "custom-flow", "Custom flow");
  const node = { id: "inspect-1", name: "Inspect", kind: "step" as const, customNodeId: "inspect",
    step: { stage: "custom" as const, enabled: true, agentId: "reviewer", before: [], after: [], commands: [] }, next: null };
  flow.graph = { entry: node.id, nodes: [node] };
  const source = workflowLibrary.schema.parse({ workflows: [flow], agents: defaultAgents,
    customNodes: [{ id: "inspect", name: "Inspect", step: node.step }] });
  const imported = importWorkflow(source, exportWorkflow(source, flow.id));
  const copy = imported.catalog.workflows.find(item => item.id === imported.rootId)!;
  const copiedNode = copy.graph!.nodes[0];
  assert.ok(copiedNode.customNodeId?.startsWith("inspect-copy-"));
  assert.ok(copiedNode.step.agentId?.startsWith("reviewer-copy-"));
  assert.equal(imported.catalog.customNodes.find(item => item.id === copiedNode.customNodeId)?.step.agentId,
    copiedNode.step.agentId);
  assert.equal(catalogIssue(imported.catalog), undefined);
});

test("a project can change a copied custom node without changing other projects", () => {
  const shared = template("empty", "custom-flow", "Custom flow");
  const node = { id: "inspect-1", name: "Inspect", kind: "step" as const, customNodeId: "inspect",
    step: { stage: "custom" as const, enabled: true, agentId: "reviewer", before: [], after: [], commands: [] }, next: null };
  shared.graph = { entry: node.id, nodes: [node] };
  const copy = structuredClone(shared);
  copy.graph!.nodes[0].step.agentId = "implementer";
  const catalog = workflowLibrary.schema.parse({ workflows: [shared], agents: defaultAgents,
    customNodes: [{ id: "inspect", name: "Inspect", step: node.step }],
    projectConfigs: [{ projectId: "repo-a", workflows: [copy] }] });
  assert.equal(catalogForProject(catalog, "repo-a").workflows[0].graph!.nodes[0].step.agentId, "implementer");
  assert.equal(catalogForProject(catalog, "repo-b").workflows[0].graph!.nodes[0].step.agentId, "reviewer");
});
