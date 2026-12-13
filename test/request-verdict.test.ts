import assert from "node:assert/strict";
import { test } from "node:test";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { createWorkflowRuns } from "../server/runs";
import type { createRunHistory } from "../server/run-history";
import { status } from "../shared/workflow";

test("Request verdict prompts the paused reviewer once in its existing chat", async () => {
  const run = status.parse({
    id: "0c38cfc0-00d8-4e6e-ae60-1090363a79e1", workflowId: "default", workflowName: "Default", title: "Review",
    target: { kind: "project", label: "Demo", directory: "/tmp/demo" }, startedAt: Date.now(), phase: "agent_input",
    agents: [{ id: "reviewer-chat", workflowId: "default", step: "Code review", name: "Reviewer", phase: "input" }],
    messages: [], jobs: [], events: [],
  });
  const history = { load: async () => [run], save: async () => {} } as unknown as ReturnType<typeof createRunHistory>;
  const runs = createWorkflowRuns(history);
  const prompts: string[] = [];
  const context = { paseo: { agents: { ref: (id: string) => {
    assert.equal(id, "reviewer-chat");
    return { send: async (prompt: string) => { prompts.push(prompt); } };
  } } } } as unknown as PluginHandlerContext;
  const requested = await runs.requestVerdict(run.id, context);
  assert.equal(requested.phase, "agent_input");
  assert.match(prompts[0], /APPROVE or BLOCK/);
  await assert.rejects(runs.requestVerdict(run.id, context), /already been requested/);
  await runs.dispose();
});
