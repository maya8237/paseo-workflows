import assert from "node:assert/strict";
import test from "node:test";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { openWorkflowFromChat } from "../client/chat-launcher";
import { consumeWorkflowLaunch, workflowLaunchFor } from "../client/workflow-launch";

test("chat launcher opens the workspace panel without unsupported params and keeps the current draft", () => {
  const opened: { workspace: string; target: unknown }[] = [];
  let prompt = "Fix the CI";
  const client = {
    composers: ({ agentId }: { agentId: string }) => [{ prompt: agentId === "agent-a" ? prompt : "Wrong chat" }],
    workspaceLayout: (workspace: string) => ({ workspaceId: workspace, open: (target: unknown) => {
      opened.push({ workspace, target });
    } }),
  } as unknown as Pick<PluginClientContext, "composers" | "workspaceLayout">;

  openWorkflowFromChat(client, "workspace-a", "agent-a");
  const first = workflowLaunchFor("workspace-a")!;
  prompt = "Review the fix";
  openWorkflowFromChat(client, "workspace-a", "agent-a");
  assert.equal(opened[0].workspace, "workspace-a");
  assert.deepEqual(opened.map(item => item.target), [{ panelId: "workflows" }, { panelId: "workflows" }]);
  assert.equal(first.objective, "Fix the CI");
  const second = workflowLaunchFor("workspace-a")!;
  assert.equal(second.objective, "Review the fix");
  assert.notEqual(first.id, second.id);
  consumeWorkflowLaunch("workspace-a", first.id);
  assert.equal(workflowLaunchFor("workspace-a"), second);
  consumeWorkflowLaunch("workspace-a", second.id);
  assert.equal(workflowLaunchFor("workspace-a"), undefined);
});
