import assert from "node:assert/strict";
import { test } from "node:test";
import { template } from "../shared/builder";
import { resolveWorkflowInputs, workflowInputFields, inputValues } from "../shared/inputs";

test("required workflow inputs validate, default, namespace, and deduplicate", () => {
  const parent = template("default", "parent", "Parent");
  parent.inputs = [{ id: "item", name: "Item", required: true }];
  const child = { ...parent, id: "child", name: "Child", inputs: [{ id: "item", name: "Child item", required: false, defaultValue: "42" }] };
  assert.throws(() => resolveWorkflowInputs([parent], {}), /Enter Item/);
  assert.throws(() => resolveWorkflowInputs([parent], { "parent.item": "  " }), /Enter Item/);
  assert.deepEqual(resolveWorkflowInputs([parent, child], { "parent.item": " PROJ-1 ", "other.item": "ignored" }), { "parent.item": "PROJ-1", "child.item": "42" });
  assert.equal(workflowInputFields([parent, child, child]).length, 2);
  assert.equal(inputValues.safeParse({ invalid: "x" }).success, false);
});

test("server rejects missing required inputs before starting agents or worktrees", async t => {
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { createWorkflowRuns } = await import("../server/runs");
  const { createRunHistory } = await import("../server/run-history");
  const { workflowLibrary } = await import("../shared/builder");
  const { runInput } = await import("../shared/workflow");
  const directory = await mkdtemp(join(tmpdir(), "paseo-inputs-"));
  const runs = createWorkflowRuns(createRunHistory(directory));
  t.after(async () => { await runs.dispose(); await rm(directory, { recursive: true, force: true }); });
  const catalog = workflowLibrary.schema.parse({});
  catalog.workflows = [{ ...template("default", "sample", "Sample"), steps: [], inputs: [{ id: "item", name: "Item", required: true }] }];
  await assert.rejects(runs.start(runInput.parse({ workflowId: "sample", objective: "Fetch", target: { kind: "directory", path: directory }, remote: "origin", jobs: [], waitMinutes: 1 }), catalog,
    { paseo: {} } as Parameters<typeof runs.start>[2]), /Enter Item/);
  assert.deepEqual((await runs.read()).runs, []);
});
