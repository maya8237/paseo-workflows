import { defineRpc, defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

export const forges = {
  github: { name: "GitHub", cli: "gh", tokenVariables: ["GH_TOKEN", "GITHUB_TOKEN", "GITHUB_PERSONAL_ACCESS_TOKEN"] },
  gitlab: { name: "GitLab", cli: "glab", tokenVariables: ["GITLAB_TOKEN", "OAUTH_TOKEN", "GITLAB_ACCESS_TOKEN", "GITLAB_PERSONAL_ACCESS_TOKEN"] },
} as const;
export type Forge = keyof typeof forges;

const schema = z.object({ github: z.boolean().default(true), gitlab: z.boolean().default(true) });
export type Integrations = z.infer<typeof schema>;
export const defaultIntegrations = schema.parse({});

export const integrationSettings = defineSettings({
  id: "integrations", scope: "host", version: 1, schema,
});

export const tokenStatus = defineRpc({
  name: "integrations.token-status", input: z.object({}),
  output: z.object({ github: z.boolean(), gitlab: z.boolean() }),
});

export function integrationIssue(kind: "default" | Forge, settings: Integrations) {
  if (kind !== "default" && !settings[kind]) {
    return `${forges[kind].name} integration is off. Turn it on in Plugin Settings → Paseo Workflows → Integrations.`;
  }
}
