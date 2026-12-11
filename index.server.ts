import type { PluginServerContext } from "@getpaseo/plugin/server";
import { workflowLibrary } from "./shared/builder";
import { read, start, stop } from "./shared/workflow";
import { createWorkflowRuns } from "./server/runs";

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(workflowLibrary);
  const runs = createWorkflowRuns();

  server.handle(read, ({ workspaceId }) => runs.read(workspaceId));
  server.handle(stop, ({ workspaceId }) => runs.stop(workspaceId));
  server.handle(start, async (input, context) => {
    const saved = await settings.read();
    if (saved.status !== "ready") throw new Error("The workflow library is unavailable.");
    return runs.start(input, saved.values, context);
  });
  return runs.dispose;
}
