import { defineRpc } from "@getpaseo/plugin";
import { z } from "zod";
import { tokenStatus } from "./integrations";
import { schedulesRead } from "./schedules";

export const agentToolGuidance = "For user requests about Paseo Workflows, use the attached paseo_workflows tools directly. "
  + "Read paseo_workflows_read_configuration for current settings, integrations, schedules, capabilities, and limitations; "
  + "read paseo_workflows_read_catalog before editing workflows and use its revision. "
  + "Ask for missing required run inputs using their labels. Users do not need to know tool names or open a tools menu. "
  + "For external service data, use the selected provider's available MCP tools; never invent unavailable tools or results.";

export const pluginGuide = `Paseo Workflows builds saved workflows from connected nodes, reusable custom node starters, shared agents, skills, hooks, and Implement If checks. A graph has a start node and unique node IDs; next/failure connections control execution, independently of positions or array order. Step types can repeat. Conditions run commands and branch on success/failure; a missing failure target fails the run. Cycles require a bounded Retry node. Call nodes run another workflow in place and then continue; callee errors follow the caller failure connection. Use set_graph/upsert_node/delete_node for graph edits, and nodeId for Implement If checks. Existing workflows open directly as connected nodes; retries become explicit and Git delivery/CI stays in a group. Read the catalog revision before editing; edits are atomic and revision guarded. Workflow settings include project scope, enabled/hidden flags, required run inputs, verification rounds, Git delivery routing, push approval, and description updates. Inputs use workflowId.inputId keys in start_run.parameters; missing required values stop before agents start. Inputs and fetched references reach every downstream agent and called workflow. Fetch context is read-only and returns JSON {source,id,title?,description,url?}; use MCP tools configured in the selected Codex/Claude provider. This plugin does not configure, enumerate, or replace provider MCP servers or provide service-specific fetch tools. Never invent a remote item when its MCP is unavailable.
Library separates workflow-owned entries from read-only Claude/Codex definitions discovered in standard host configuration files. Reload providers rereads definitions; optional project directory includes inherited project definitions. Use paseo_workflows_read_provider_library for the same discovery. Native skills use Include provider skills; native agents/hooks retain provider lifecycle and are not automatically assigned to workflow steps. Discovery does not execute hooks, restart sessions, or promise a complete live inventory.
Default plans, implements, checks, reviews, and fixes locally. Call workflow shares the checkout, original objective, run inputs, and fetched context. GitHub/GitLab integrations exist only for deterministic Git delivery: commit/push, PR/MR descriptions, CI monitoring and repair. Automatic routing uses the Git remote and enabled authenticated integration; otherwise it stays local. Push approval is explicit in Run activity; no agent tool approves a push. Untouched Git starter workflows follow integration visibility; customized entries remain user-controlled.
Schedules support one-time, daily, and weekly local-time runs with time zones and weekdays; each saves its explicit target, objective, checkout mode, parameters, delivery options, and agent overrides. The Runs page includes a Scheduled section; immediate and scheduled runs use the same setup form. Open Workflows once after a host/plugin restart to provide the schedule context; missed occurrences are skipped. Runs can be read, stopped, and resumed from saved checkpoints. Execute step trials an If check in a temporary worktree. Catalog history lists and restores workflow versions with revision checks.
Workflows > Settings groups project variables and overrides with host integrations and defaults. Edit workflows in Editor, find history and bulk actions under Editor > More > Manage workflows, and edit reusable agents, skills, hooks, and nodes in Library. The installed SDK exposes settings to server tools as read-only: edit them in Workflows > Settings. GitHub credentials use gh or GH_TOKEN/GITHUB_TOKEN/GITHUB_PERSONAL_ACCESS_TOKEN; GitLab uses glab or GITLAB_TOKEN/OAUTH_TOKEN/GITLAB_ACCESS_TOKEN/GITLAB_PERSONAL_ACCESS_TOKEN, with optional GITLAB_HOST. Credentials stay private; discovery reports only booleans. Device appearance is not readable from daemon tools. Tools listed here are available to new interactive management chats when enabled; workflow-run agents keep provider MCP tools and do not receive management tools.`;

export const configurationRead = defineRpc({
  name: "configuration.read", input: z.object({}),
  output: z.object({
    guide: z.string(),
    settings: z.array(z.object({ id: z.string(), scope: z.string(), location: z.string(), status: z.string(),
      revision: z.string().optional(), values: z.record(z.string(), z.unknown()).optional() })),
    credentials: tokenStatus.output,
    schedules: schedulesRead.output.shape.schedules,
    tools: z.array(z.object({ name: z.string(), description: z.string(), scope: z.string(), enabled: z.boolean(),
      inputSchema: z.record(z.string(), z.unknown()) })),
  }),
});
export type Configuration = z.infer<typeof configurationRead.output>;
