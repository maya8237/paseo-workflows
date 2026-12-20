import assert from "node:assert/strict";
import { test } from "node:test";
import { template, workflowLibrary } from "../shared/builder";
import { stepsFor } from "../server/steps";

test("Plan uses a read-only agent and ends with a firm no-edit boundary", async () => {
  const workflow = template("empty", "plan-only", "Plan only");
  workflow.steps = [{ stage: "plan", enabled: true, agentId: "implementer", before: [], after: [], commands: [],
    instructions: "Implement this now." }];
  const catalog = workflowLibrary.schema.parse({});
  const agent = catalog.agents.find(item => item.id === "implementer")!;
  agent.instructions = "Implement this now.";
  const calls: { mode: string; prompt: string }[] = [];
  const steps = stepsFor(process.cwd(), workflow, catalog, new AbortController().signal,
    () => {}, () => {}, async (config, prompt) => { calls.push({ mode: config.mode, prompt }); return "Plan"; }, () => {});
  await steps.defaultAgent("plan", "Plan the task.");
  assert.equal(calls[0].mode, "read-only");
  assert.match(calls[0].prompt, /Planner boundary: inspect and plan only/);
  assert.ok(calls[0].prompt.lastIndexOf("Planner boundary") > calls[0].prompt.lastIndexOf("Implement this now"));
});
