import assert from "node:assert/strict";
import { test } from "node:test";
import { workflowLibrary, type Workflow } from "../shared/builder";

function hookReferences(workflow: Workflow) {
  const steps = workflow.graph
    ? workflow.graph.nodes.flatMap(node => node.kind === "legacy-delivery" ? node.steps ?? [node.step]
      : node.kind === "step" ? [node.step] : [node.step])
    : workflow.steps;
  return steps.flatMap(step => [...step.before, ...step.after,
    ...(step.ifChecks ?? []).flatMap(check => [...check.before, ...check.after])]);
}

test("built-in catalog workflow seeds do not reference absent hooks", () => {
  const catalog = workflowLibrary.schema.parse({});
  const hookIds = new Set(catalog.hooks.map(hook => hook.id));
  for (const workflow of catalog.workflows) {
    const missing = hookReferences(workflow).filter(id => !hookIds.has(id));
    assert.deepEqual(missing, [], `${workflow.id} seed references unavailable hooks`);
  }
});
