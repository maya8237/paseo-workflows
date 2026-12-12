import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { defaultAgents, workflowLibrary } from "../shared/builder";
import { integrationDefault, integrationDefaultVisible, markCustomizedDefaults, seedGenericAgents } from "../shared/integration-defaults";
import { createCatalogStore } from "../server/catalog";

const catalog = () => workflowLibrary.schema.parse({});

test("only pristine integration defaults follow integration visibility", () => {
  const values = catalog();
  const github = values.workflows.find(item => item.id === "github-pr-repair")!;
  const fetcher = values.agents.find(item => item.id === "fetcher")!;
  assert.equal(integrationDefault(github), "github");
  assert.equal(integrationDefault(fetcher), undefined);
  assert.equal(integrationDefaultVisible(github, { github: false, gitlab: true }, { github: true }), false);
  assert.equal(integrationDefaultVisible(github, { github: true, gitlab: true }, { github: false }), false);
  assert.equal(integrationDefaultVisible(github, { github: true, gitlab: true }, { github: true }), true);
  assert.equal(integrationDefaultVisible(fetcher, { github: false, gitlab: false }, { github: false, gitlab: false }), true);
  assert.equal(integrationDefaultVisible({ ...github, name: "My GitHub workflow" }, { github: false, gitlab: true }), true);
  assert.equal(integrationDefaultVisible({ ...github, customized: true }, { github: false, gitlab: true }), true);
  assert.equal(integrationDefaultVisible({ ...github, id: "my-workflow" }, { github: false, gitlab: true }), true);
  assert.equal(integrationDefaultVisible({ ...fetcher, instructions: "My instructions" }, { github: false, gitlab: true }), true);
  assert.equal(integrationDefaultVisible({ ...fetcher, hidden: true }, { github: false, gitlab: true }), true);
  assert.equal(integrationDefault(values.workflows.find(item => item.id === "default")!), undefined);
});

test("default edits are sticky across undo, restore, recreated IDs, and library saves", async t => {
  const directory = await mkdtemp(join(tmpdir(), "paseo-integration-defaults-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const initial = catalog();
  const github = initial.workflows.find(item => item.id === "github-pr-repair")!;
  const fetcher = initial.agents.find(item => item.id === "fetcher")!;
  const store = createCatalogStore(async () => ({ revision: "legacy", values: initial }), directory);
  const original = await store.read();
  const changed = await store.update(original.revision, values => ({ ...values,
    workflows: values.workflows.map(item => item.id === github.id ? { ...item, hidden: true } : item),
    agents: values.agents.map(item => item.id === fetcher.id ? { ...item, instructions: "Changed instructions" } : item),
  }));
  assert.equal(changed.values.workflows.find(item => item.id === github.id)?.customized, true);
  assert.equal(changed.values.agents.find(item => item.id === fetcher.id)?.customized, true);
  const reverted = await store.update(changed.revision, values => ({ ...values,
    workflows: values.workflows.map(item => item.id === github.id ? { ...github, customized: false } : item),
    agents: values.agents.map(item => item.id === fetcher.id ? { ...fetcher, customized: false } : item),
  }));
  assert.equal(reverted.values.agents.find(item => item.id === fetcher.id)?.customized, true);
  const version = (await store.versions(github.id)).find(item => item.revision === original.revision)!;
  const restored = await store.restore(reverted.revision, version.revision, github.id);
  assert.equal(restored.values.workflows.find(item => item.id === github.id)?.customized, true);
  const removed = await store.update(restored.revision, values => ({ ...values, genericAgentsSeeded: undefined,
    agents: values.agents.filter(item => item.id !== fetcher.id) }));
  assert.equal(removed.values.genericAgentsSeeded, true, "Older clients cannot reset the migration marker.");
  const reloaded = createCatalogStore(async () => { throw new Error("Unexpected legacy load"); }, directory);
  assert.ok(!(await reloaded.read()).values.agents.some(item => item.id === fetcher.id), "Deleted seeded agents must stay deleted.");
  const recreated = await store.update(removed.revision, values => ({ ...values, agents: [...values.agents, fetcher] }));
  assert.equal(recreated.values.agents.find(item => item.id === fetcher.id)?.customized, true);
  assert.equal(initial.workflows.find(item => item.id === github.id)?.customized, undefined, "Legacy source is not mutated.");
});

test("legacy customized defaults stay user-made and generic agent seeding runs once", () => {
  const before = catalog();
  before.workflows.find(item => item.id === "github-pr-repair")!.name = "Already customized";
  const after = catalog();
  assert.equal(markCustomizedDefaults(before, after).workflows.find(item => item.id === "github-pr-repair")?.customized, true);
  const legacy = { ...catalog(), agents: defaultAgents.filter(item => item.id !== "fetcher") };
  const seeded = seedGenericAgents(legacy);
  assert.equal(seeded.genericAgentsSeeded, true);
  assert.equal(markCustomizedDefaults(seeded, { ...seeded, genericAgentsSeeded: false }).genericAgentsSeeded, true);
  assert.ok(seeded.agents.some(item => item.id === "fetcher"));
  const removed = { ...seeded, agents: seeded.agents.filter(item => item.id !== "fetcher") };
  assert.ok(!seedGenericAgents(removed).agents.some(item => item.id === "fetcher"));
  const collision = seedGenericAgents({ ...legacy, agents: [...legacy.agents, { ...defaultAgents.find(item => item.id === "fetcher")!, instructions: "User owned" }] });
  assert.equal(collision.agents.find(item => item.id === "fetcher")?.instructions, "User owned");
});


test("loading a customized legacy Default does not turn automatic routing on", () => {
  const values = catalog();
  const saved = values.workflows.find(item => item.id === "default")!;
  saved.name = "My local task workflow";
  delete saved.autoRoute;
  saved.steps = [];
  const loaded = workflowLibrary.schema.parse(values).workflows.find(item => item.id === "default")!;
  assert.equal(loaded.autoRoute, undefined);
  assert.equal(integrationDefaultVisible(loaded, { github: false, gitlab: false }), true);
  assert.equal(catalog().workflows.find(item => item.id === "default")!.autoRoute, true);
});


test("fetcher migration preserves a full existing agent library within schema limits", () => {
  const values = catalog();
  values.agents = Array.from({ length: 99 }, (_, index) => ({ ...defaultAgents[0], id: `user-agent-${index}` }));
  values.workflows = [];
  const migrated = seedGenericAgents(values);
  assert.equal(migrated.agents.length, 100);
  assert.ok(migrated.agents.slice(0, 99).every((agent, index) => agent.id === `user-agent-${index}`));
  assert.ok(workflowLibrary.schema.safeParse(migrated).success);
});

test("generic migration preserves legacy service fetchers and their customizations", async t => {
  const directory = await mkdtemp(join(tmpdir(), "paseo-legacy-fetchers-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const values = catalog();
  const legacyFetchers = ["jira-fetcher", "confluence-fetcher", "github-pr-fetcher", "gitlab-mr-fetcher"].map(id => ({
    ...defaultAgents[0], id, name: `My ${id}`, hidden: true, customized: true, instructions: `Custom instructions for ${id}`,
  }));
  values.agents = [...values.agents.filter(item => item.id !== "fetcher"), ...legacyFetchers];
  const store = createCatalogStore(async () => ({ revision: "legacy-specific-fetchers", values }), directory);
  const loaded = await store.read();
  assert.ok(loaded.values.agents.some(item => item.id === "fetcher"));
  assert.deepEqual(loaded.values.agents.filter(item => legacyFetchers.some(legacy => legacy.id === item.id)), legacyFetchers);
  const saved = await store.update(loaded.revision, current => current);
  assert.deepEqual(saved.values.agents.filter(item => legacyFetchers.some(legacy => legacy.id === item.id)), legacyFetchers);
  assert.ok(legacyFetchers.every(agent => integrationDefaultVisible(agent, { github: false, gitlab: false }, { github: false, gitlab: false })));
});
