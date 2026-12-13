import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { defaultAgents, template, workflowLibrary, type Catalog } from "../shared/builder";
import { integrationDefault, integrationDefaultVisible, markCustomizedDefaults, seedGenericAgents, seedGitRepair } from "../shared/integration-defaults";
import { createCatalogStore } from "../server/catalog";

const catalog = () => workflowLibrary.schema.parse({});

test("only pristine integration defaults follow integration visibility", () => {
  const values = catalog();
  const github = values.workflows.find(item => item.id === "git-repair")!;
  const fetcher = values.agents.find(item => item.id === "fetcher")!;
  assert.equal(integrationDefault(github), "git");
  assert.equal(integrationDefault(fetcher), undefined);
  assert.equal(integrationDefaultVisible(github, { github: false, gitlab: false }, { github: true }), false);
  assert.equal(integrationDefaultVisible(github, { github: true, gitlab: true }, { github: false, gitlab: false }), true);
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
  const github = initial.workflows.find(item => item.id === "git-repair")!;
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
  before.workflows.find(item => item.id === "git-repair")!.name = "Already customized";
  const after = catalog();
  assert.equal(markCustomizedDefaults(before, after).workflows.find(item => item.id === "git-repair")?.customized, true);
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

test("stock Codex agents migrate to Paseo default while explicit choices remain intact", () => {
  const stock = defaultAgents.map(agent => ({ ...agent, provider: "codex" }));
  const customized = { ...stock[0], provider: "codex/o3", instructions: "Keep my explicit model." };
  const bypassMode = { ...stock[1], provider: "claude/sonnet", mode: "bypassPermissions" };
  const migrated = seedGenericAgents({ ...catalog(), agents: [...stock, customized, bypassMode], genericAgentsSeeded: true });
  assert.equal(migrated.agents.find(agent => agent.id === "planner")?.provider, "paseo-default");
  assert.equal(migrated.agents.find(agent => agent.id === "planner")?.mode, "read-only");
  assert.equal(migrated.agents.find(agent => agent.instructions === "Keep my explicit model.")?.provider, "codex/o3");
  assert.equal(migrated.agents.find(agent => agent.mode === "bypassPermissions")?.provider, "claude/sonnet");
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
  values.workflows = [template("empty", "user-workflow", "User workflow")];
  const migrated = seedGenericAgents(values);
  assert.equal(migrated.agents.length, 100);
  assert.equal(migrated.workflows.length, 1, "A starter cannot reference missing agents in a user-owned library.");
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

function legacyCatalog(): Catalog {
  const defaults = template("default", "default", "Default");
  defaults.steps = defaults.steps.map(step => step.stage === "call"
    ? { ...step, routes: { github: "github-pr-repair", gitlab: "gitlab-mr-repair" } } : step);
  return { ...catalog(), genericAgentsSeeded: true, workflows: [defaults,
    template("github", "github-pr-repair", "GitHub PR Repair"), template("gitlab", "gitlab-mr-repair", "GitLab MR Repair")] };
}

test("new catalogs seed one Git Repair and route both providers to it", () => {
  const values = catalog();
  assert.deepEqual(values.workflows.map(workflow => workflow.id), ["default", "git-repair"]);
  assert.equal(values.workflows[1].kind, "git");
  assert.deepEqual(values.workflows[0].steps.find(step => step.stage === "call")?.routes, { github: "git-repair", gitlab: "git-repair" });
  assert.equal(integrationDefaultVisible(values.workflows[1], { github: false, gitlab: true }, { github: false, gitlab: true }), true);
  assert.equal(integrationDefaultVisible(values.workflows[1], { github: true, gitlab: false }, { github: false, gitlab: false }), true,
    "Missing credentials should show a warning at run time, not hide the workflow from the editor.");
});

test("an older catalog without repair starters gains Git Repair once", () => {
  const existing = catalog();
  existing.workflows = [template("default", "default", "Default")];
  existing.workflows[0].customized = true;
  const migrated = seedGitRepair(existing);
  assert.deepEqual(migrated.workflows.map(workflow => workflow.id), ["default", "git-repair"]);
  assert.equal(migrated.workflows[0].customized, true);
  assert.equal(seedGitRepair({ ...migrated, workflows: migrated.workflows.slice(0, 1) }).workflows.length, 1,
    "Deleting the seeded workflow must not recreate it.");
});

test("pristine provider defaults merge once without resetting earlier agent migration", () => {
  const legacy = legacyCatalog();
  const migrated = seedGenericAgents(legacy);
  assert.equal(migrated.gitRepairSeeded, true);
  assert.deepEqual(migrated.workflows.map(workflow => workflow.id), ["default", "git-repair"]);
  assert.ok(workflowLibrary.schema.safeParse(migrated).success);
  assert.deepEqual(legacy.workflows.map(workflow => workflow.id), ["default", "github-pr-repair", "gitlab-mr-repair"]);
  const deleted = { ...migrated, workflows: migrated.workflows.filter(workflow => workflow.id !== "git-repair")
    .map(workflow => ({ ...workflow, steps: workflow.steps.filter(step => step.stage !== "call") })) };
  assert.ok(!seedGenericAgents(deleted).workflows.some(workflow => workflow.id === "git-repair"));
  assert.equal(markCustomizedDefaults(migrated, { ...migrated, gitRepairSeeded: false }).gitRepairSeeded, true);
});

test("customized provider defaults and customized callers keep their settings and targets", () => {
  const legacy = legacyCatalog();
  legacy.workflows[0] = { ...legacy.workflows[0], customized: true, name: "My routing" };
  legacy.workflows[1] = { ...legacy.workflows[1], customized: true, name: "My GitHub", rounds: 8 };
  const before = structuredClone(legacy.workflows);
  const migrated = seedGitRepair(legacy);
  for (const workflow of before) assert.deepEqual(migrated.workflows.find(item => item.id === workflow.id), workflow);
  assert.ok(migrated.workflows.some(workflow => workflow.id === "git-repair"));
  assert.ok(workflowLibrary.schema.safeParse(migrated).success);
  const collision = legacyCatalog();
  const userWorkflow = template("empty", "git-repair", "User-owned name");
  collision.workflows.push(userWorkflow);
  const loaded = seedGitRepair(collision);
  assert.deepEqual(loaded.workflows, collision.workflows, "A user-owned stock ID must not be overwritten or newly called.");
});

test("catalog migration survives persistence and keeps custom node names and instructions", async t => {
  const directory = await mkdtemp(join(tmpdir(), "paseo-git-migration-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const legacy = legacyCatalog();
  const custom = template("empty", "custom-review", "Custom review");
  custom.graph = { entry: "custom-node", nodes: [{ id: "custom-node", name: "Security review", kind: "step", next: null,
    step: { stage: "review", enabled: true, agentId: "reviewer", instructions: "Check authorization boundaries.", before: [], after: [], commands: [] } }] };
  legacy.workflows.push(custom);
  const store = createCatalogStore(async () => ({ revision: "legacy", values: legacy }), directory);
  const initial = await store.read();
  assert.equal(initial.values.workflows.filter(workflow => workflow.kind === "git").length, 1);
  const saved = await store.update(initial.revision, values => values);
  const reloaded = createCatalogStore(async () => { throw new Error("Unexpected legacy read"); }, directory);
  const loaded = await reloaded.read();
  assert.deepEqual(loaded.values, saved.values);
  assert.deepEqual(loaded.values.workflows.find(workflow => workflow.id === custom.id), custom);
});

test("Git Repair migration respects a full library and preserves graph caller targets", () => {
  const legacy = legacyCatalog();
  const caller = template("empty", "custom-caller", "Custom caller");
  caller.graph = { entry: "call-github", nodes: [{ id: "call-github", name: "Custom delivery", kind: "step", next: null,
    step: { stage: "call", enabled: true, agentId: null, before: [], after: [], commands: [], targetWorkflowId: "github-pr-repair" } }] };
  legacy.workflows.push(caller);
  const migrated = seedGitRepair(legacy);
  assert.deepEqual(migrated.workflows.find(workflow => workflow.id === caller.id), caller);
  assert.ok(migrated.workflows.some(workflow => workflow.id === "github-pr-repair"));
  assert.ok(!migrated.workflows.some(workflow => workflow.id === "gitlab-mr-repair"));
  assert.ok(workflowLibrary.schema.safeParse(migrated).success);
  const full = legacyCatalog();
  full.workflows[0].customized = true;
  full.workflows.push(...Array.from({ length: 97 }, (_, index) => template("empty", `user-${index}`, `User ${index}`)));
  const loaded = seedGitRepair(full);
  assert.equal(loaded.workflows.length, 100);
  assert.deepEqual(loaded.workflows, full.workflows);
  assert.ok(workflowLibrary.schema.safeParse(loaded).success);
});
