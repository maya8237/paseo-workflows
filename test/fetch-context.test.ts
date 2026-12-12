import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { template } from "../shared/builder";
import { runDefault } from "../server/isolated-runner";
import { git } from "../server/git";

test("fetch context rejects edits, oversized results, and missing IDs before planning", async t => {
  const cwd = await mkdtemp(join(tmpdir(), "paseo-fetch-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const signal = new AbortController().signal;
  await git(cwd, signal, "init", "-b", "main");
  await git(cwd, signal, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-m", "Initial");
  const workflow = template("default", "sample", "Sample");
  workflow.steps.unshift({ stage: "fetch", enabled: true, agentId: "jira-fetcher", before: [], after: [], commands: [] });
  let edits = false;
  let message = JSON.stringify({ source: "Jira", id: "SAMPLE-2", description: "Task" });
  const hooks = {
    signal, log: () => {}, checks: async () => [], ifChecks: async () => [],
    agent: async (stage: string) => {
      assert.equal(stage, "fetch", "Invalid fetch context must stop before planning.");
      if (edits) await writeFile(join(cwd, "unexpected.txt"), "Changed");
      return message;
    },
  };
  edits = true;
  await assert.rejects(runDefault(cwd, workflow, "Fetch latest", hooks), /fetcher changed the checkout/);
  await rm(join(cwd, "unexpected.txt"));
  edits = false;
  message = JSON.stringify({ source: "Jira", description: "Task" });
  await assert.rejects(runDefault(cwd, workflow, "Fetch latest", hooks), /fetcher must return JSON/);
  message = "x".repeat(32001);
  await assert.rejects(runDefault(cwd, workflow, "Fetch latest", hooks), /exceeds 32 KB/);
});
