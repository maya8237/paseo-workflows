import assert from "node:assert/strict";
import { test } from "node:test";
import { catalogIssue, template, workflowLibrary, type Step } from "../shared/builder";
import { graphIssue, migrateWorkflowGraph, workflowGraph, type GraphNode, type WorkflowGraph } from "../shared/graph";

const step = (stage: Step["stage"] = "check"): Step => ({ stage, enabled: true, agentId: null, before: [], after: [], commands: [] });
const node = (id: string, next: string | null = null): GraphNode => ({ id, kind: "step", step: step(), next });

test("graph validation separates node identity from repeated stage and traversal order", () => {
  const graph: WorkflowGraph = { entry: "second", nodes: [node("first"), node("second", "first")] };
  assert.equal(graphIssue(graph), undefined);
  assert.ok(workflowGraph.safeParse(graph).success);
  const workflow = { ...template("empty", "custom", "Custom"), graph };
  assert.ok(workflowLibrary.schema.safeParse({ workflows: [workflow] }).success);
  assert.equal(graphIssue({ entry: null, nodes: [] }), undefined);
  assert.match(graphIssue({ ...graph, entry: "missing" })!, /start/);
  assert.match(graphIssue({ entry: "first", nodes: [node("first"), node("first")] })!, /unique/);
  assert.match(graphIssue({ entry: "first", nodes: [node("first", "missing")] })!, /missing/);
  assert.match(graphIssue({ entry: "first", nodes: [node("first"), node("orphan")] })!, /disconnected/);
  assert.equal(workflowGraph.safeParse({ entry: "bad id", nodes: [] }).success, false);
});

test("conditions and retry gates require meaningful configuration and every cycle must cross a bounded gate", () => {
  const condition: GraphNode = { ...node("condition", "success"), kind: "condition", failure: "retry" };
  const retry: GraphNode = { ...node("retry", "condition"), kind: "retry", maxVisits: 2 };
  const graph: WorkflowGraph = { entry: "condition", nodes: [condition, node("success"), retry] };
  assert.match(graphIssue(graph)!, /command/);
  condition.step.commands = [{ executable: "node", args: ["-e", "process.exit(0)"], timeoutSeconds: 5 }];
  assert.equal(graphIssue(graph), undefined);
  assert.match(graphIssue({ ...graph, nodes: [condition, node("success"), { ...retry, maxVisits: undefined }] })!, /attempt limit/);
  assert.equal(workflowGraph.safeParse({ ...graph, nodes: [condition, node("success"), { ...retry, maxVisits: 0 }] }).success, false);
  assert.match(graphIssue({ entry: "first", nodes: [node("first", "second"), node("second", "first")] })!, /loop/);
  // A Retry elsewhere does not legalize an independent unbounded subcycle.
  assert.match(graphIssue({ entry: "retry", nodes: [{ ...retry, next: "first" }, node("first", "second"), node("second", "first")] })!, /loop/);
});

test("legacy migration is nonmutating and idempotent, with explicit verification and CI repair loops", () => {
  const original = template("default", "coding", "Coding");
  const snapshot = structuredClone(original);
  const migrated = migrateWorkflowGraph(original);
  assert.deepEqual(original, snapshot);
  assert.deepEqual(migrated.steps, original.steps, "Legacy snapshot remains unchanged.");
  assert.equal(graphIssue(migrated.graph!), undefined);
  assert.ok(migrated.graph!.nodes.some(node => node.kind === "retry" && node.maxVisits === original.rounds - 1));
  assert.ok(migrated.graph!.nodes.some(node => node.id === "fix-1"));
  assert.equal(migrateWorkflowGraph(migrated), migrated);
  const delivery = template("gitlab", "delivery", "Delivery");
  const grouped = migrateWorkflowGraph(delivery);
  assert.equal(graphIssue(grouped.graph!), undefined);
  assert.equal(grouped.graph!.nodes[0].step.stage, "branch");
  const byId = new Map(grouped.graph!.nodes.map(node => [node.id, node]));
  assert.equal(byId.get("watch-1")!.failure, "retry-ci");
  assert.equal(byId.get("retry-ci")!.next, "review-ci");
  assert.equal(byId.get("review-ci")!.next, "fix-1");
  assert.equal(byId.get("retry-ci")!.maxVisits, delivery.rounds);
  assert.equal(byId.get("fix-1")!.next, "commit-1");
  assert.deepEqual(grouped.graph!.nodes.filter(node => node.kind === "step" && node.id !== "review-ci").map(node => node.step), delivery.steps.filter(step => step.stage !== "fix").concat(delivery.steps.filter(step => step.stage === "fix")));
  assert.deepEqual(byId.get("review-ci")!.step, delivery.steps.find(step => step.stage === "review"));
  const oldGroup = { ...delivery, graph: { entry: "delivery-1", nodes: [{ id: "delivery-1", kind: "legacy-delivery" as const,
    step: step("watch"), steps: structuredClone(delivery.steps), next: null }] } };
  const expanded = migrateWorkflowGraph(oldGroup);
  assert.equal(graphIssue(expanded.graph!), undefined);
  assert.equal(expanded.graph!.nodes.find(node => node.id === "watch-1")!.failure, "retry-ci");
  assert.deepEqual(oldGroup.graph.nodes[0].steps, delivery.steps, "Existing saved delivery settings stay intact.");
  assert.equal(migrateWorkflowGraph(template("empty", "blank", "Blank")).graph!.entry, null);
  const disabledFix = structuredClone(original);
  disabledFix.steps.find(node => node.stage === "fix")!.enabled = false;
  assert.ok(!migrateWorkflowGraph(disabledFix).graph!.nodes.some(node => node.kind === "retry"));
});

test("projecting a saved pipeline for editing preserves metadata and never mutates the saved definition", () => {
  const original = template("default", "saved", "Saved workflow");
  original.inputs = [{ id: "issue", name: "Issue", required: true }];
  original.projectId = "project-1";
  original.hidden = true;
  original.autoRoute = true;
  original.requirePushApproval = true;
  original.updateDescription = false;
  const check = original.steps.find(step => step.stage === "check")!;
  check.commands = [{ executable: "node", args: ["--test"], timeoutSeconds: 30 }];
  check.before = ["setup"];
  original.steps.find(step => step.stage === "final")!.commands = [];
  const snapshot = structuredClone(original);
  const projected = migrateWorkflowGraph(original);
  assert.equal(original.graph, undefined, "Opening the editor must not mutate the saved pipeline.");
  assert.deepEqual(original, snapshot);
  assert.equal(projected.projectId, original.projectId);
  assert.deepEqual(projected.inputs, original.inputs);
  assert.equal(projected.autoRoute, true);
  assert.equal(projected.hidden, true);
  assert.equal(projected.requirePushApproval, true);
  assert.equal(projected.updateDescription, false);
  assert.deepEqual(projected.graph!.nodes.find(node => node.id === "final-1")!.step.commands, check.commands,
    "Final checks inherit configured check commands, matching pipeline behavior.");
  projected.graph!.nodes.find(node => node.id === "check-1")!.step.commands[0].args.push("changed");
  projected.graph!.nodes.find(node => node.id === "check-1")!.step.before.push("changed");
  assert.deepEqual(original, snapshot, "Changing projected node configuration cannot change the saved pipeline by reference.");
  assert.deepEqual(migrateWorkflowGraph(original).graph!.nodes.find(node => node.id === "check-1")!.step.commands, check.commands,
    "Discard and reopen derive clean values from the unchanged saved definition.");
});

test("custom library nodes are independent of agents and workflow copies survive library deletion", () => {
  const values = workflowLibrary.schema.parse({});
  const reusable = { id: "inspect", name: "Inspect", description: "Inspect the change",
    step: { stage: "custom" as const, enabled: true, agentId: "reviewer", before: [], after: [], commands: [] } };
  values.customNodes.push(reusable);
  const customStep = structuredClone(reusable.step);
  const copy: GraphNode = { id: "inspect-1", kind: "step", customNodeId: reusable.id, name: reusable.name,
    step: customStep, next: null };
  const flow = { ...template("empty", "custom-flow", "Custom flow"), graph: { entry: copy.id, nodes: [copy] } };
  values.workflows.push(flow);
  assert.equal(catalogIssue(values), undefined);
  values.customNodes = [];
  assert.equal(catalogIssue(values), undefined, "An inserted copy keeps its settings after its library starter is removed.");
  copy.step.agentId = null;
  assert.match(catalogIssue(values) ?? "", /Choose an agent or command/);
});

test("migrating pipeline retry settings respects rounds, disabled steps, and explicit existing graphs", () => {
  const pipeline = template("default", "saved", "Saved workflow");
  pipeline.rounds = 1;
  assert.ok(!migrateWorkflowGraph(pipeline).graph!.nodes.some(node => node.kind === "retry"));
  pipeline.rounds = 4;
  pipeline.steps.find(step => step.stage === "check")!.enabled = false;
  pipeline.steps.find(step => step.stage === "review")!.enabled = false;
  pipeline.steps.find(step => step.stage === "final")!.enabled = false;
  assert.ok(!migrateWorkflowGraph(pipeline).graph!.nodes.some(node => node.kind === "retry"));
  const graph: WorkflowGraph = { entry: "custom", nodes: [{ ...node("custom"), name: "My custom node", position: { x: 456, y: 123 } }] };
  const custom = { ...pipeline, graph };
  assert.equal(migrateWorkflowGraph(custom), custom);
  assert.equal(custom.graph, graph, "Existing graph IDs, connections, labels, and positions are never regenerated.");
});
