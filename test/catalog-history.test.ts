import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { workflowLibrary } from "../shared/builder";
import { createCatalogStore } from "../server/catalog";

test("workflow version restore is revision guarded and preserves current catalog references", async t => {
  const directory = await mkdtemp(join(tmpdir(), "paseo-catalog-history-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const initial = workflowLibrary.schema.parse({});
  const store = createCatalogStore(async () => ({ revision: "legacy", values: initial }), directory);
  const original = await store.read();
  const workflow = original.values.workflows[0];
  const edited = await store.update(original.revision, catalog => ({
    ...catalog, workflows: catalog.workflows.map(item => item.id === workflow.id ? { ...item, name: "Edited" } : item),
  }));
  const versions = await store.versions(workflow.id);
  assert.equal(versions.length, 1);
  assert.equal(versions[0].workflow?.name, workflow.name);
  const restored = await store.restore(edited.revision, versions[0].revision, workflow.id);
  assert.equal(restored.values.workflows.find(item => item.id === workflow.id)?.name, workflow.name);
  await assert.rejects(store.restore(edited.revision, versions[0].revision, workflow.id), /changed/);
});
