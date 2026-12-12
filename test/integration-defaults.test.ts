import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { defaultAgents, workflowLibrary } from "../shared/builder";
import { integrationDefault, integrationDefaultVisible, markCustomizedDefaults, seedIntegrationAgents } from "../shared/integration-defaults";
import { createCatalogStore } from "../server/catalog";

const catalog = () => workflowLibrary.schema.parse({});

test("only pristine integration defaults follow integration visibility", () => {
  const values = catalog();
  const github = values.workflows.find(item => item.id === "github-pr-repair")!;
  const jira = values.agents.find(item => item.id === "jira-fetcher")!;
  assert.equal(integrationDefault(github), "github");
  assert.equal(integrationDefault(jira), "jira");
  assert.equal(integrationDefaultVisible(github, { github: false, gitlab: true }, { github: true }), false);
  assert.equal(integrationDefaultVisible(github, { github: true, gitlab: true }, { github: false }), false);
  assert.equal(integrationDefaultVisible(github, { github: true, gitlab: true }, { github: true }), true);
  assert.equal(integrationDefaultVisible(jira, { github: true, gitlab: true }), false);
  assert.equal(integrationDefaultVisible(jira, { github: true, gitlab: true, jira: { enabled: true, host: "https://jira.example.com" } }, { jira: true }), true);
  assert.equal(integrationDefaultVisible({ ...github, name: "My GitHub workflow" }, { github: false, gitlab: true }), true);
  assert.equal(integrationDefaultVisible({ ...github, customized: true }, { github: false, gitlab: true }), true);
  assert.equal(integrationDefaultVisible({ ...github, id: "my-workflow" }, { github: false, gitlab: true }), true);
  assert.equal(integrationDefaultVisible({ ...jira, instructions: "My instructions" }, { github: false, gitlab: true }), true);
  assert.equal(integrationDefaultVisible({ ...jira, hidden: true }, { github: false, gitlab: true }), true);
  assert.equal(integrationDefault(values.workflows.find(item => item.id === "default")!), undefined);
});

test("default edits are sticky across undo, restore, recreated IDs, and library saves", async t => {
  const directory = await mkdtemp(join(tmpdir(), "paseo-integration-defaults-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const initial = catalog();
  const github = initial.workflows.find(item => item.id === "github-pr-repair")!;
  const jira = initial.agents.find(item => item.id === "jira-fetcher")!;
  const store = createCatalogStore(async () => ({ revision: "legacy", values: initial }), directory);
  const original = await store.read();
  const changed = await store.update(original.revision, values => ({ ...values,
    workflows: values.workflows.map(item => item.id === github.id ? { ...item, hidden: true } : item),
    agents: values.agents.map(item => item.id === jira.id ? { ...item, instructions: "Changed instructions" } : item),
  }));
  assert.equal(changed.values.workflows.find(item => item.id === github.id)?.customized, true);
  assert.equal(changed.values.agents.find(item => item.id === jira.id)?.customized, true);
  const reverted = await store.update(changed.revision, values => ({ ...values,
    workflows: values.workflows.map(item => item.id === github.id ? { ...github, customized: false } : item),
    agents: values.agents.map(item => item.id === jira.id ? { ...jira, customized: false } : item),
  }));
  assert.equal(reverted.values.agents.find(item => item.id === jira.id)?.customized, true);
  const version = (await store.versions(github.id)).find(item => item.revision === original.revision)!;
  const restored = await store.restore(reverted.revision, version.revision, github.id);
  assert.equal(restored.values.workflows.find(item => item.id === github.id)?.customized, true);
  const removed = await store.update(restored.revision, values => ({ ...values, integrationAgentsSeeded: undefined,
    agents: values.agents.filter(item => item.id !== jira.id) }));
  assert.equal(removed.values.integrationAgentsSeeded, true, "Older clients cannot reset the migration marker.");
  const reloaded = createCatalogStore(async () => { throw new Error("Unexpected legacy load"); }, directory);
  assert.ok(!(await reloaded.read()).values.agents.some(item => item.id === jira.id), "Deleted seeded agents must stay deleted.");
  const recreated = await store.update(removed.revision, values => ({ ...values, agents: [...values.agents, jira] }));
  assert.equal(recreated.values.agents.find(item => item.id === jira.id)?.customized, true);
  assert.equal(initial.workflows.find(item => item.id === github.id)?.customized, undefined, "Legacy source is not mutated.");
});

test("legacy customized defaults stay user-made and integration agent seeding runs once", () => {
  const before = catalog();
  before.workflows.find(item => item.id === "github-pr-repair")!.name = "Already customized";
  const after = catalog();
  assert.equal(markCustomizedDefaults(before, after).workflows.find(item => item.id === "github-pr-repair")?.customized, true);
  const legacy = { ...catalog(), agents: defaultAgents.filter(item => !item.id.endsWith("fetcher")) };
  const seeded = seedIntegrationAgents(legacy);
  assert.equal(seeded.integrationAgentsSeeded, true);
  assert.equal(markCustomizedDefaults(seeded, { ...seeded, integrationAgentsSeeded: false }).integrationAgentsSeeded, true);
  assert.ok(seeded.agents.some(item => item.id === "jira-fetcher"));
  const removed = { ...seeded, agents: seeded.agents.filter(item => item.id !== "jira-fetcher") };
  assert.ok(!seedIntegrationAgents(removed).agents.some(item => item.id === "jira-fetcher"));
  const collision = seedIntegrationAgents({ ...legacy, agents: [...legacy.agents, { ...defaultAgents.find(item => item.id === "jira-fetcher")!, instructions: "User owned" }] });
  assert.equal(collision.agents.find(item => item.id === "jira-fetcher")?.instructions, "User owned");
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
  const migrated = seedIntegrationAgents(values);
  assert.equal(migrated.agents.length, 100);
  assert.ok(migrated.agents.slice(0, 99).every((agent, index) => agent.id === `user-agent-${index}`));
  assert.ok(workflowLibrary.schema.safeParse(migrated).success);
});
