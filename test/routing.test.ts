import assert from "node:assert/strict";
import { test } from "node:test";
import { workflowChain, workflowLibrary, workflowNodes } from "../shared/builder";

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
