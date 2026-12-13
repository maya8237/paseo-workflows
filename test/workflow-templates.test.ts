import assert from "node:assert/strict";
import { test } from "node:test";
import { catalogIssue, template, templateDescriptions, workflowLibrary } from "../shared/builder";
import { migrateWorkflowGraph } from "../shared/graph";

test("Default with Fetch requires an item, fetches first, then calls Default", () => {
  const catalog = workflowLibrary.schema.parse({});
  const workflow = template("fetch-default", "fetch-request", "Fetch request");

  assert.equal(workflow.kind, "default");
  assert.deepEqual(workflow.steps.map(step => step.stage), ["fetch", "call"]);
  const [fetch, call] = workflow.steps;
  assert.equal(fetch.agentId, "fetcher");
  assert.match(fetch.instructions ?? "", /Do not plan/);
  assert.equal(call.targetWorkflowId, "default");
  assert.deepEqual(workflow.inputs, [{ id: "item", name: "Item ID or search",
    description: "An issue key, page ID, merge request URL, or search query.", required: true }]);
  assert.match(templateDescriptions["fetch-default"], /does not plan or edit files/);

  const graph = migrateWorkflowGraph(workflow).graph!;
  assert.equal(graph.entry, "fetch-1");
  assert.deepEqual(graph.nodes.map(node => node.id), ["fetch-1", "call-1"]);
  assert.equal(graph.nodes[0].next, "call-1");

  catalog.workflows.push(workflow);
  assert.equal(catalogIssue(catalog), undefined);
  assert.match(catalogIssue({ ...catalog, workflows: catalog.workflows.filter(item => item.id !== "default") }) ?? "",
    /Fetch request → Call workflow references a missing workflow/);
});
