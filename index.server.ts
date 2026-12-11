import type { PluginHandlerContext, PluginServerContext } from "@getpaseo/plugin/server";
import { workflowLibrary } from "./shared/builder";
import { agentToolsSettings, saveCatalog, watchCatalog, workflowRunAgentLabel } from "./shared/catalog";
import { integrationSettings, tokenStatus } from "./shared/integrations";
import { executeStep, read, resume, start, stop, type RunInput } from "./shared/workflow";
import { createCatalogStore } from "./server/catalog";
import { workflowTools } from "./server/agent-tools";
import { forgeToken } from "./server/forge";
import { createWorkflowRuns } from "./server/runs";

export default function contribute(server: PluginServerContext) {
  const legacy = server.registerSettings(workflowLibrary);
  const catalog = createCatalogStore(async () => {
    const saved = await legacy.read();
    if (saved.status !== "ready") throw new Error("The saved workflow library is invalid. Restore it before editing workflows.");
    return saved;
  });
  const integrations = server.registerSettings(integrationSettings);
  const agentTools = server.registerSettings(agentToolsSettings);
  const runs = createWorkflowRuns();

  const startRun = async (input: RunInput, context: PluginHandlerContext) => {
    const [saved, configured] = await Promise.all([catalog.read(), integrations.read()]);
    if (configured.status !== "ready") throw new Error("The integration settings are unavailable. Check Plugin Settings.");
    return runs.start(input, saved.values, context, configured.values);
  };
  const resumeRun = async (runId: string, context: PluginHandlerContext) => {
    const [saved, configured] = await Promise.all([catalog.read(), integrations.read()]);
    if (configured.status !== "ready") throw new Error("The integration settings are unavailable. Check Plugin Settings.");
    return runs.resume(runId, saved.values, context, configured.values);
  };
  const enabled = async () => {
    const saved = await agentTools.read();
    return saved.status === "ready" && saved.values.enabled;
  };
  const tools = workflowTools({ catalog, runs, startRun, resumeRun, enabled });
  server.addHook("agent.open.before", async ({ request }) => {
    if (request.purpose !== "interactive" || request.background || request.labels[workflowRunAgentLabel] || !await enabled()) return;
    return { ...request, tools: [...request.tools, ...tools] };
  });

  server.handle(saveCatalog, ({ revision, values }) => catalog.update(revision, () => values));
  server.handle(watchCatalog, async (_, { push, signal }) => {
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
  server.handle(executeStep, async (input, context) => {
    const saved = await catalog.read();
    return runs.executeStep(input, saved.values, context);
  });
  server.handle(tokenStatus, async () => {
    const [github, gitlab] = await Promise.all([
      forgeToken("github", "github.com"), forgeToken("gitlab", process.env.GITLAB_HOST ?? "gitlab.com"),
    ]);
    return { github: Boolean(github), gitlab: Boolean(gitlab) };
  });
  server.handle(start, startRun);
  return runs.dispose;
}
