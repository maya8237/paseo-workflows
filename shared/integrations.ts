import { defineRpc, defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const forges = {
  github: { name: "GitHub", cli: "gh", tokenVariables: ["GH_TOKEN", "GITHUB_TOKEN", "GITHUB_PERSONAL_ACCESS_TOKEN"] },
  gitlab: { name: "GitLab", cli: "glab", tokenVariables: ["GITLAB_TOKEN", "OAUTH_TOKEN", "GITLAB_ACCESS_TOKEN", "GITLAB_PERSONAL_ACCESS_TOKEN"] },
} as const;
export type Forge = keyof typeof forges;

export const atlassianServices = {
  jira: { name: "Jira", tokenVariable: "JIRA_API_TOKEN", emailVariable: "JIRA_EMAIL" },
  confluence: { name: "Confluence", tokenVariable: "CONFLUENCE_API_TOKEN", emailVariable: "CONFLUENCE_EMAIL" },
} as const;
export type AtlassianService = keyof typeof atlassianServices;

// Keep context paths for self-managed installations and Confluence Cloud's /wiki.
export const integrationHost = z.string().trim().max(2048).refine(value => {
  if (!value) return true;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash
      && !url.pathname.split("/").some(part => /%2f|%5c/i.test(part));
  } catch { return false; }
}, "Enter an HTTPS base URL without credentials, query parameters, or a fragment.");
const atlassianConfig = z.object({ enabled: z.boolean(), host: integrationHost }).refine(
  value => !value.enabled || Boolean(value.host), "Configure a host before enabling the integration.");
const schema = z.object({
  github: z.boolean().default(true), gitlab: z.boolean().default(true),
  jira: atlassianConfig.optional(), confluence: atlassianConfig.optional(),
});
export type Integrations = z.infer<typeof schema>;
export const defaultIntegrations = schema.parse({});

export const integrationSettings = defineSettings({
  id: "integrations", scope: "host", version: 1, schema,
});

export const tokenStatus = defineRpc({
  name: "integrations.token-status", input: z.object({}),
  output: z.object({ github: z.boolean(), gitlab: z.boolean(), jira: z.boolean(), confluence: z.boolean() }),
});
export type IntegrationCredentials = z.infer<typeof tokenStatus.output>;

export function integrationIssue(kind: "default" | Forge, settings: Integrations, credentials?: Partial<IntegrationCredentials>) {
  if (kind === "default") return;
  const { name, cli } = forges[kind];
  if (credentials?.[kind] === false) {
    const hostHint = kind === "gitlab" ? " For self-managed GitLab, set GITLAB_HOST to its hostname and port if needed." : "";
    return `${name} credentials are missing. Sign in with ${cli} on the Paseo host or set a token.${hostHint} Refresh credentials in Plugin Settings.`;
  }
  if (!settings[kind]) return `${name} integration is off. Turn it on in Plugin Settings → Paseo Workflows → Integrations.`;
}
