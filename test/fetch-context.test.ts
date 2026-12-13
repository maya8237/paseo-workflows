import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { template } from "../shared/builder";
import { runDefault } from "../server/isolated-runner";
import { parseFetchedReference } from "../server/fetched-reference";
import { git } from "../server/git";

test("fetch context rejects edits, oversized results, and missing IDs before planning", async t => {
  const cwd = await mkdtemp(join(tmpdir(), "paseo-fetch-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const signal = new AbortController().signal;
  await git(cwd, signal, "init", "-b", "main");
  await git(cwd, signal, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-m", "Initial");
  const workflow = template("default", "sample", "Sample");
  workflow.steps.unshift({ stage: "fetch", enabled: true, agentId: "fetcher", before: [], after: [], commands: [] });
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

test("fetcher can return a reference amid realistic commentary, a JSON fence, and embedded braces", async t => {
  const cwd = await mkdtemp(join(tmpdir(), "paseo-fetch-noisy-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const signal = new AbortController().signal;
  await git(cwd, signal, "init", "-b", "main");
  await git(cwd, signal, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--allow-empty", "-m", "Initial");
  const workflow = template("empty", "sample", "Sample");
  workflow.steps = [{ stage: "fetch", enabled: true, agentId: "fetcher", before: [], after: [], commands: [] }];
  const reply = `I searched the project tracker and found the matching issue.\n\nTool result summary:\n\`\`\`json\n${JSON.stringify({
    source: "Jira", id: "SAMPLE-42", title: "Keep literal braces {here}",
    description: "Preserve this text: {\"mode\": \"safe\"}; then say \"done\".",
    url: "https://example.atlassian.net/browse/SAMPLE-42",
  }, null, 2)}\n\`\`\`\n\nThat is the only matching item.`;
  let fetched: unknown;
  await runDefault(cwd, workflow, "Fetch SAMPLE-42", {
    signal, log: () => {}, checks: async () => [], ifChecks: async () => [], agent: async () => reply,
    fetched: reference => { fetched = reference; },
  });
  assert.deepEqual(fetched, {
    source: "Jira", id: "SAMPLE-42", title: "Keep literal braces {here}",
    description: "Preserve this text: {\"mode\": \"safe\"}; then say \"done\".",
    url: "https://example.atlassian.net/browse/SAMPLE-42",
  });
});

test("fetcher rejects multiple different reference objects in a noisy reply", () => {
  assert.throws(() => parseFetchedReference('Found two items: {"source":"Jira","id":"A-1","description":"First"} '
    + '{"source":"Jira","id":"A-2","description":"Second"}'), /must return JSON/);
});
