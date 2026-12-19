import { providerLibraryRead } from "./shared/provider-library";
import { readProviderLibrary } from "./server/provider-library";
import { z } from "zod";
import { configurationRead, pluginGuide, agentToolGuidance, type Configuration } from "./shared/plugin-info";
import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { workflowAvailable, workflowChain, workflowLibrary } from "./shared/builder";
import { agentToolsSettings, catalogVersions, restoreCatalogVersion, saveCatalog, watchCatalog, workflowRunAgentLabel } from "./shared/catalog";
import { resolveWorkflowInputs } from "./shared/inputs";
import { catalogForProject } from "./shared/project-config";
import { integrationSettings, tokenStatus } from "./shared/integrations";
import { approvePush, executeStep, read, requestVerdict, resume, start, stop, type RunInput } from "./shared/workflow";
import { createCatalogStore } from "./server/catalog";
import { workflowTools } from "./server/agent-tools";
import { forgeHasCredentials } from "./server/forge";
import { createWorkflowRuns } from "./server/runs";
import { createSchedules } from "./server/schedules";
import { schedulesRead, schedulesSave, schedulesDelete, schedulesSetEnabled } from "./shared/schedules";
import { worktreeSettings } from "./shared/worktrees";

export default function contribute(server: PluginServerContext) {
  server.handle(providerLibraryRead, ({ cwd }) => readProviderLibrary(cwd));
  const legacy = server.registerSettings(workflowLibrary);
  const catalog = createCatalogStore(async () => {
    const saved = await legacy.read();
    if (saved.status !== "ready") throw new Error("The saved workflow library is invalid. Restore it before editing workflows.");
    return saved;
  });
  const integrations = server.registerSettings(integrationSettings);
  const worktrees = server.registerSettings(worktreeSettings);
  const agentTools = server.registerSettings(agentToolsSettings);
  const runs = createWorkflowRuns(undefined, server.notifications, async () => {
    const saved = await worktrees.read();
    if (saved.status !== "ready") throw new Error("Worktree folder settings are invalid. Check Workflows → Settings → Host.");
    return saved.values;
  });
  const schedules = createSchedules(async (schedule, context) => {
    const result = await startRun({
      target: schedule.target, checkoutMode: schedule.checkoutMode, workflowId: schedule.workflowId,
      automatic: schedule.automatic,
      objective: schedule.objective, parameters: schedule.parameters, title: schedule.title ?? "", remote: schedule.remote ?? "origin",
      jobs: schedule.jobs ?? [], waitMinutes: schedule.waitMinutes ?? 30, agentOverrides: schedule.agentOverrides,
    }, context);
    return { id: result.id };
  }, id => runs.read(id), undefined, undefined, async schedule => {
    const { values } = await catalog.read();
    const projectId = schedule.target.kind === "project" ? schedule.target.projectId : undefined;
    const configured = catalogForProject(values, projectId);
    const workflow = configured.workflows.find(item => item.id === schedule.workflowId);
    if (!workflow?.enabled) throw new Error("Choose an enabled workflow before scheduling it.");
    if (!workflowAvailable(workflow, projectId)) throw new Error("This workflow is available only in its Paseo project. Choose that project as the schedule location.");
    const chains = ([undefined, "github", "gitlab"] as const).map(route => workflowChain(configured, workflow, route));
    const issue = chains.find(chain => chain.issue)?.issue;
    if (issue) throw new Error(issue);
    const workflows = [...new Map(chains.flatMap(chain => chain.workflows).map(item => [item.id, item])).values()];
    const parameters = resolveWorkflowInputs(workflows, schedule.parameters);
    if (workflows.some(item => item.kind === "default") && !schedule.objective && !Object.keys(parameters).length) {
      throw new Error("Enter a task or workflow input values before scheduling this workflow.");
    }
  });

  const startRun = async (input: RunInput, context: PluginHandlerContext) => {
    const [saved, configured] = await Promise.all([catalog.read(), integrations.read()]);
    if (configured.status !== "ready") throw new Error("The integration settings are unavailable. Check Workflows → Settings → Host.");
    return runs.start(input, saved.values, context, configured.values);
  };
  const resumeRun = async (runId: string, context: PluginHandlerContext) => {
    const [saved, configured] = await Promise.all([catalog.read(), integrations.read()]);
    if (configured.status !== "ready") throw new Error("The integration settings are unavailable. Check Workflows → Settings → Host.");
    return runs.resume(runId, saved.values, context, configured.values);
  };
  const enabled = async () => {
    const saved = await agentTools.read();
    return saved.status === "ready" && saved.values.enabled;
  };
  const startRunFromChat = async (input: RunInput, context: PluginHandlerContext) => {
    const started = await startRun(input, context);
    void server.notifications?.send({ title: "Workflow run started", body: `${started.workflowName} · Open run activity`,
      key: `workflow-run-${started.id}`, open: { type: "screen", screenId: "workflow-launcher", params: { runId: started.id } } })
      .catch(() => {});
    return started;
  };
  const tools = workflowTools({ catalog, runs, startRun: startRunFromChat, resumeRun, enabled, readConfiguration, schedules: {
    list: schedules.list, save: schedules.save, delete: schedules.delete, setEnabled: schedules.setEnabled,
    setContext: schedules.setContext,
  } });
  async function readCredentials() {
    const [github, gitlab] = await Promise.all([forgeHasCredentials("github"), forgeHasCredentials("gitlab")]);
    return { github, gitlab };
  }
  async function readConfiguration(): Promise<Configuration> {
    const [git, management, saved, credentials, scheduled, folders] = await Promise.all([
      integrations.read(), agentTools.read(), catalog.read(), readCredentials(), schedules.list(), worktrees.read(),
    ]);
    return configurationRead.output.parse({ guide: `${pluginGuide}\nWorkflows → Settings → Project stores a JSON variable dictionary and overrides for shared agents, skills, hooks, reusable nodes, and complete workflows per Paseo project. {{project.key}} expands in instructions, skills, hooks, and node commands; variables also reach agent task prompts. Existing check-only overrides remain supported. Run-only agent overrides take precedence. Editor → More → Share or import exports a workflow with called workflows, custom node definitions, agents, skills, and hooks; export_workflow and import_workflow provide the same bundle to management chats. The Run with workflow pill above an agent chat opens run setup for that chat’s workspace with the draft task. Chat-started runs send a link notification to the selected run; workflow agent questions notify with a link to that agent's chat. Worktree folders are host settings with a global folder and per-project overrides; without an override, persistent plugin data stores new worktrees. Run input automatic=true avoids questions, retries reviewer verdicts, and skips push approval gates; blocked tools can still fail the run. Interactive runs waiting for a reviewer verdict expose a Request verdict button in Runs.`, credentials, schedules: scheduled,
      settings: [
        { id: "integrations", scope: "host", location: "Workflows → Settings → Host → Integrations", status: git.status,
          ...(git.status === "ready" ? { revision: git.revision, values: git.values } : {}) },
        { id: "worktrees", scope: "host", location: "Workflows → Settings → Host → Worktree folders", status: folders.status,
          ...(folders.status === "ready" ? { revision: folders.revision, values: folders.values } : {}) },
        { id: "agent-tools", scope: "host", location: "Workflows → Settings → Host → Agent tools", status: management.status,
          ...(management.status === "ready" ? { revision: management.revision, values: management.values } : {}) },
        { id: "workflow-library", scope: "host", location: "Workflows → Editor / Library", status: "ready", revision: saved.revision },
        { id: "appearance", scope: "device", location: "Workflows → Settings → Host → Appearance", status: "device-only" },
      ],
      tools: tools.map(tool => ({ name: tool.name, description: tool.description, scope: "interactive management chat",
        enabled: management.status === "ready" && management.values.enabled, inputSchema: z.toJSONSchema(tool.input) })),
    });
  }
  server.handle(configurationRead, () => readConfiguration());
  server.addHook("agent.open.before", async ({ request }, context) => {
    schedules.setContext(context);
    if (request.purpose !== "interactive" || request.background || request.labels[workflowRunAgentLabel] || !await enabled()) return;
    return { ...request,
      tools: request.capabilities?.tools === false ? request.tools : [...request.tools, ...tools],
      appendSystemPrompt: request.capabilities?.appendSystemPrompt === false ? request.appendSystemPrompt
        : [...(request.appendSystemPrompt ?? []), agentToolGuidance] };
  });

  server.handle(saveCatalog, ({ revision, values }) => catalog.update(revision, () => values));
  server.handle(catalogVersions, async ({ workflowId }) => ({ versions: await catalog.versions(workflowId) }));
  server.handle(restoreCatalogVersion, ({ revision, version, workflowId }) =>
    catalog.restore(revision, version, workflowId));
  server.handle(watchCatalog, async (_, context) => {
    const { push, signal } = context;
    schedules.setContext(context);
    let updated = false;
    const unsubscribe = catalog.subscribe(snapshot => {
      updated = true;
      void push(snapshot).catch(() => {});
    });
    try {
      const initial = await catalog.read();
      if (!updated) await push(initial);
      if (!signal.aborted) await new Promise<void>(resolve => signal.addEventListener("abort", () => resolve(), { once: true }));
    } finally {
      unsubscribe();
    }
  });
  server.handle(read, ({ runId }) => runs.read(runId));
  server.handle(stop, ({ runId }) => runs.stop(runId));
  server.handle(resume, ({ runId }, context) => resumeRun(runId, context));
  server.handle(approvePush, ({ runId, gateId }) => runs.approvePush(runId, gateId));
  server.handle(requestVerdict, ({ runId }, context) => runs.requestVerdict(runId, context));
  server.handle(executeStep, async (input, context) => {
    const saved = await catalog.read();
    return runs.executeStep(input, saved.values, context);
  });
  server.handle(tokenStatus, () => readCredentials());
  server.handle(start, startRun);
  server.handle(schedulesRead, async (_, context) => { schedules.setContext(context); return { schedules: await schedules.list() }; });
  server.handle(schedulesSave, async ({ schedule }, context) => { schedules.setContext(context); return schedules.save(schedule); });
  server.handle(schedulesDelete, async ({ scheduleId }, context) => { schedules.setContext(context); return { schedules: await schedules.delete(scheduleId) }; });
  server.handle(schedulesSetEnabled, async ({ scheduleId, enabled: on }, context) => { schedules.setContext(context); return { schedules: await schedules.setEnabled(scheduleId, on) }; });
  void schedules.ready.catch(error => console.error("Could not load Paseo Workflows schedules.", error instanceof Error ? error.message : "Unknown error"));
  return async () => { await schedules.dispose(); await Promise.all([runs.dispose(), schedules.ready.catch(() => {})]); };
}
