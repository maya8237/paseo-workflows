import { defaultAgents, template, type Agent, type Catalog, type Workflow } from "./builder";
import type { Forge, IntegrationCredentials, Integrations } from "./integrations";

type Integration = Forge | "git";
type Entry = Agent | Workflow;
const workflowSeeds = {
  default: template("default", "default", "Default"),
  "git-repair": template("git", "git-repair", "Git Repair"),
  "github-pr-repair": template("github", "github-pr-repair", "GitHub PR Repair"),
  "gitlab-mr-repair": template("gitlab", "gitlab-mr-repair", "GitLab MR Repair"),
};
const legacyDefault = { ...workflowSeeds.default, steps: workflowSeeds.default.steps.map(step => step.stage === "call"
  ? { ...step, routes: { github: "github-pr-repair", gitlab: "gitlab-mr-repair" } } : step) };
const previousDefaultAgents = defaultAgents.map(agent => ({ ...agent, provider: "codex" }));
// Canonical keys keep comparisons independent of object construction order.
function content(value: unknown): string {
  return JSON.stringify(value, (_key, item) => item && typeof item === "object" && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).filter(key => key !== "customized").sort().map(key => [key, item[key]])) : item);
}

function seed(entry: Entry): { entry: Entry; integration?: Integration } | undefined {
  if ("steps" in entry) {
    if (entry.id === "default" && content(entry) === content(legacyDefault)) return { entry: legacyDefault };
    const original = workflowSeeds[entry.id as keyof typeof workflowSeeds];
    return original ? { entry: original, integration: original.kind === "default" ? undefined : original.kind } : undefined;
  }
  const original = defaultAgents.find(agent => agent.id === entry.id);
  return original ? { entry: original } : undefined;
}

export function integrationDefault(entry: Entry): Integration | undefined {
  const original = seed(entry);
  return !entry.customized && original && content(entry) === content(original.entry) ? original.integration : undefined;
}

export function integrationDefaultVisible(entry: Entry, settings?: Integrations, credentials?: Partial<IntegrationCredentials>) {
  const integration = integrationDefault(entry);
  if (!integration) return true;
  if (integration === "git") return !settings || settings.github || settings.gitlab;
  const enabled = settings?.[integration];
  return (!settings || Boolean(enabled)) && credentials?.[integration] !== false;
}

export function markCustomizedDefaults(before: Catalog, after: Catalog): Catalog {
  const mark = <T extends Entry>(previous: T[], next: T[]): T[] => next.map(entry => {
    if (!seed(entry)) return entry;
    const old = previous.find(item => item.id === entry.id);
    const customized = Boolean(entry.customized || old?.customized || !old || content(old) !== content(seed(old)?.entry)
      || content(old) !== content(entry));
    return customized ? { ...entry, customized: true } : entry;
  });
  return { ...after, genericAgentsSeeded: before.genericAgentsSeeded || after.genericAgentsSeeded,
    gitRepairSeeded: before.gitRepairSeeded || after.gitRepairSeeded,
    workflows: mark(before.workflows, after.workflows), agents: mark(before.agents, after.agents) };
}

export function seedGenericAgents(catalog: Catalog): Catalog {
  catalog = seedGitRepair(catalog);
  // Stock agents from earlier releases were hardcoded to Codex. Upgrade only exact stock
  // definitions; a user's provider, mode, or other edits remain theirs.
  catalog = { ...catalog, agents: catalog.agents.map(agent => {
    if (agent.customized) return agent;
    const previous = previousDefaultAgents.find(item => item.id === agent.id);
    return previous && content(agent) === content(previous)
      ? { ...agent, provider: "paseo-default" }
      : agent;
  }) };
  if (catalog.genericAgentsSeeded) return catalog;
  const fetcher = defaultAgents.find(agent => agent.id === "fetcher");
  const missing = fetcher && !catalog.agents.some(entry => entry.id === fetcher.id) && catalog.agents.length < 100;
  return { ...catalog, genericAgentsSeeded: true,
    agents: missing ? [...catalog.agents, { ...fetcher, skills: [...fetcher.skills] }] : catalog.agents };
}

export function seedGitRepair(catalog: Catalog): Catalog {
  if (catalog.gitRepairSeeded) return catalog;
  const pristine = (workflow: Workflow, original: Workflow) => !workflow.customized && content(workflow) === content(original);
  const legacyIds = ["github-pr-repair", "gitlab-mr-repair"] as const;
  const oldSeeds = catalog.workflows.filter(workflow => legacyIds.some(id => workflow.id === id && pristine(workflow, workflowSeeds[id])));
  const oldDefault = catalog.workflows.find(workflow => workflow.id === "default" && pristine(workflow, legacyDefault));
  const existing = catalog.workflows.find(workflow => workflow.id === "git-repair");
  if (existing && !pristine(existing, workflowSeeds["git-repair"])) {
    return { ...catalog, gitRepairSeeded: true };
  }
  const requiredAgents = ["reviewer", "fixer"];
  if (!existing && requiredAgents.some(id => !catalog.agents.some(agent => agent.id === id))) {
    return { ...catalog, gitRepairSeeded: true };
  }
  const workflows = catalog.workflows.map(workflow => workflow === oldDefault ? structuredClone(workflowSeeds.default) : workflow);
  // A customized caller may still depend on a provider-specific workflow. Keep that target intact.
  const referenced = new Set(workflows.flatMap(workflow => {
    const steps = [...workflow.steps, ...(workflow.graph?.nodes.flatMap(node => [node.step, ...(node.steps ?? [])]) ?? [])];
    return steps.flatMap(step => [step.targetWorkflowId, ...Object.values(step.routes ?? {})].filter((id): id is string => Boolean(id)));
  }));
  const removable = oldSeeds.filter(workflow => !referenced.has(workflow.id));
  const migrated = workflows.filter(workflow => !removable.some(old => old.id === workflow.id));
  if (!existing && migrated.length >= 100) return { ...catalog, gitRepairSeeded: true };
  if (!existing) migrated.push(structuredClone(workflowSeeds["git-repair"]));
  return { ...catalog, gitRepairSeeded: true, workflows: migrated };
}
