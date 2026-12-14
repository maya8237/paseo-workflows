import assert from "node:assert/strict";
import { test } from "node:test";
import { template, defaultAgents } from "../shared/builder";
import { stepsFor } from "../server/steps";

test("node instructions reach the selected agent without changing shared agent instructions", async () => {
  const workflow = template("default", "custom", "Custom");
  workflow.steps = [{ stage: "implement", enabled: true, agentId: "implementer", before: [], after: [], commands: [],
    instructions: "Use the project migration checklist." }];
  const catalog = { workflows: [workflow], agents: defaultAgents, skills: [], hooks: [], customNodes: [], projectConfigs: [] };
  let received = "";
  const steps = stepsFor(process.cwd(), workflow, catalog, new AbortController().signal, () => {}, () => {},
    async (_agent, prompt) => { received = prompt; return "done"; }, () => {});

  await steps.agent("implement", "Migrate the project.");
  assert.match(received, /Migrate the project\./);
  assert.match(received, /Use the project migration checklist\./);
  assert.equal(defaultAgents.find(agent => agent.id === "implementer")?.instructions, "");
});
