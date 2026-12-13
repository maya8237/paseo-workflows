import assert from "node:assert/strict";
import { test } from "node:test";
import { template } from "../shared/builder";
import { runDefault } from "../server/isolated-runner";

test("reviewer can finish its verdict after an intervening message", async () => {
  const workflow = template("default", "review-only", "Review only");
  workflow.steps = workflow.steps.filter(step => step.stage === "review");
  let followUp = "";
  await runDefault(process.cwd(), workflow, "Check the change", {
    signal: new AbortController().signal,
    log() {}, checks: async () => [], ifChecks: async () => [],
    agent: async (_stage, _prompt, afterTurn) => {
      followUp = await afterTurn?.("I need another look before approving.") ?? "";
      assert.match(followUp, /APPROVE or BLOCK/);
      assert.equal(await afterTurn?.("APPROVE\nLooks correct."), undefined);
      return "APPROVE\nLooks correct.";
    },
  }, false);
  assert.ok(followUp);
});
