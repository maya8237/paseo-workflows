import assert from "node:assert/strict";
import test from "node:test";
import type { PluginClientContext } from "@getpaseo/plugin/client";
import { openWorkflowFromChat } from "../client/chat-launcher";

test("chat launcher uses its agent's workspace and current draft each time", () => {
  const opened: { workspace: string; params: Readonly<Record<string, string | number>> }[] = [];
  const client = {
    composers: ({ agentId }: { agentId: string }) => [{ prompt: agentId === "agent-a" ? "Fix the CI" : "Wrong chat" }],
    workspaceLayout: (workspace: string) => ({ open: ({ params }: { params: Readonly<Record<string, string | number>> }) => {
      opened.push({ workspace, params });
    } }),
  } as unknown as Pick<PluginClientContext, "composers" | "workspaceLayout">;

  openWorkflowFromChat(client, "workspace-a", "agent-a");
  openWorkflowFromChat(client, "workspace-a", "agent-a");
  assert.equal(opened[0].workspace, "workspace-a");
  assert.equal(opened[0].params.objective, "Fix the CI");
  assert.equal(opened[0].params.newRun, "1");
  assert.notEqual(opened[0].params.launchId, opened[1].params.launchId);
});
