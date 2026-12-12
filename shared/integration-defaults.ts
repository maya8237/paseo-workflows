import { defaultAgents, template, type Agent, type Catalog, type Workflow } from "./builder";
import type { AtlassianService, Forge, IntegrationCredentials, Integrations } from "./integrations";

type Integration = Forge | AtlassianService;
type Entry = Agent | Workflow;
const workflowSeeds = {
  default: template("default", "default", "Default"),
  "github-pr-repair": template("github", "github-pr-repair", "GitHub PR Repair"),
  "gitlab-mr-repair": template("gitlab", "gitlab-mr-repair", "GitLab MR Repair"),
};
const agentServices: Record<string, Integration> = {
  "jira-fetcher": "jira", "confluence-fetcher": "confluence", "github-pr-fetcher": "github", "gitlab-mr-fetcher": "gitlab",
};

// Canonical keys keep comparisons independent of object construction order.
function content(value: unknown): string {
  return JSON.stringify(value, (_key, item) => item && typeof item === "object" && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).filter(key => key !== "customized").sort().map(key => [key, item[key]])) : item);
}

function seed(entry: Entry): { entry: Entry; integration?: Integration } | undefined {
  if ("steps" in entry) {
    const original = workflowSeeds[entry.id as keyof typeof workflowSeeds];
    return original ? { entry: original, integration: original.kind === "default" ? undefined : original.kind } : undefined;
  }
  const integration = agentServices[entry.id];
  const original = defaultAgents.find(agent => agent.id === entry.id);
  return original ? { entry: original, integration } : undefined;
}

export function integrationDefault(entry: Entry): Integration | undefined {
  const original = seed(entry);
  return !entry.customized && original && content(entry) === content(original.entry) ? original.integration : undefined;
}

export function integrationDefaultVisible(entry: Entry, settings?: Integrations, credentials?: Partial<IntegrationCredentials>) {
  const integration = integrationDefault(entry);
  if (!integration) return true;
  const enabled = integration === "github" || integration === "gitlab" ? settings?.[integration] : settings?.[integration]?.enabled;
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
  return { ...after, integrationAgentsSeeded: before.integrationAgentsSeeded || after.integrationAgentsSeeded,
    workflows: mark(before.workflows, after.workflows), agents: mark(before.agents, after.agents) };
}

export function seedIntegrationAgents(catalog: Catalog): Catalog {
  if (catalog.integrationAgentsSeeded) return catalog;
  const missing = defaultAgents.filter(agent => agentServices[agent.id] && !catalog.agents.some(entry => entry.id === agent.id));
  return { ...catalog, integrationAgentsSeeded: true,
    agents: [...catalog.agents, ...missing.slice(0, Math.max(0, 100 - catalog.agents.length)).map(agent => ({ ...agent, skills: [...agent.skills] }))] };
}
