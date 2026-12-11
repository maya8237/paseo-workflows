import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import type { DeliveryOptions } from "../shared/workflow";
import { catalogIssue, workflowChain, workflowLibrary, workflowNodes } from "../shared/builder";
import { runDelivery } from "../server/delivery";
import { git } from "../server/git";
import { assessJobs } from "../server/gitlab";

const signal = new AbortController().signal;
const options: DeliveryOptions = {
  title: "Workflows test", remote: "origin", jobs: ["build"], waitMinutes: 1,
  commit: true, push: true, mergeRequest: true, branchFromDefault: true,
  watch: true, repair: true, review: true, maxFixes: 1,
};

async function checkout(t: TestContext, remoteUrl: string) {
  const parent = await mkdtemp(join(tmpdir(), "paseo-delivery-test-"));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const cwd = join(parent, "checkout");
  const remote = join(parent, "remote.git");
  const signedLog = "https://logs.actions.githubusercontent.com/example";
  const g = (...args: string[]) => git(cwd, signal, ...args);
  await mkdir(cwd);
  await g("init", "-b", "main");
  await g("config", "user.name", "Test");
  await g("config", "user.email", "test@example.invalid");
  const source = join(cwd, "source.txt");
  await writeFile(source, "original");
  await g("add", "--", "source.txt");
  await g("commit", "-m", "Initial");
  const base = await g("rev-parse", "HEAD");
  await g("clone", "--bare", cwd, remote);
  await g("remote", "add", "origin", remoteUrl);

  const script = join(parent, "ssh.cjs");
  await writeFile(script, `
    const { spawnSync } = require("node:child_process");
    if (process.env.GITHUB_TOKEN || process.env.GH_TOKEN || process.env.GITLAB_TOKEN) process.exit(2);
    const command = process.argv.find(value => /^git-(upload|receive)-pack /.test(value));
    if (!command) process.exit(2);
    const [, kind] = command.match(/^git-(upload|receive)-pack /);
    const result = spawnSync("git", [kind + "-pack", ${JSON.stringify(remote)}], { stdio: "inherit" });
    process.exit(result.status ?? 1);
  `);
  const quote = (value: string) => "'" + value.replace(/'/g, "'\\''") + "'";
  const env = {
    GITHUB_TOKEN: "fixture", GITLAB_TOKEN: "fixture", GITLAB_HOST: "gitlab.com",
    GIT_SSH_COMMAND: `${quote(process.execPath)} ${quote(script)}`, GIT_SSH_VARIANT: "simple",
  };
  for (const [key, value] of Object.entries(env)) {
    const old = process.env[key];
    process.env[key] = value;
    t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
  }
  await writeFile(source, "changed");
  return { base, cwd, g, remote, signedLog, source };
}

test("GitHub branches from default, reuses the PR, and repairs a selected job with review before every fix or push", async t => {
  const { base, cwd, g, remote, signedLog, source } = await checkout(t, "git@github.com:team/project.git");
  const events: string[] = [];
  const shas: string[] = [];
  const pr = { number: 7, html_url: "https://github.com/team/project/pull/7" };
  let requests = 0;
  let branch = "";
  t.mock.method(globalThis, "fetch", async (input: URL, init?: RequestInit) => {
    const url = new URL(input);
    const headers = new Headers(init?.headers);
    if (url.href === signedLog) {
      assert.equal(headers.has("authorization"), false);
      return new Response("Build diagnostic from the job log");
    }
    assert.equal(url.origin, "https://api.github.com");
    assert.equal(headers.get("authorization"), "Bearer fixture");
    const path = url.pathname.slice("/repos/team/project".length);
    if (!path) return Response.json({ default_branch: "main" });
    if (path === "/pulls" && init?.method === "POST") {
      const body = JSON.parse(String(init.body));
      assert.match(body.head, /^paseo\/github-/);
      assert.equal(body.base, "main");
      branch = body.head;
      requests++;
      return Response.json(pr);
    }
    if (path === "/pulls") return Response.json(requests ? [pr] : []);
    if (path === "/actions/runs") {
      const sha = await git(remote, signal, "rev-parse", `refs/heads/${branch}`);
      assert.equal(url.searchParams.get("head_sha"), sha);
      assert.equal(url.searchParams.get("branch"), branch);
      if (!shas.includes(sha)) shas.push(sha);
      const id = shas.length;
      const run = {
        id, workflow_id: 1, event: "pull_request", run_attempt: 1, status: "completed", conclusion: "failure",
        head_sha: sha, head_branch: branch, head_repository: { full_name: "team/project" }, html_url: `https://github.com/team/project/actions/runs/${id}`,
      };
      return Response.json({ workflow_runs: [run, { ...run, id: 99, head_sha: base },
        { ...run, id: 98, head_repository: { full_name: "fork/project" } }] });
    }
    if (/^\/actions\/runs\/[12]\/jobs$/.test(path)) {
      return Response.json({ jobs: [
        { id: 2, name: "build", status: "completed", conclusion: path.includes("/2/") ? "success" : "failure",
          html_url: "https://github.com/team/project/actions/jobs/2" },
        { id: 3, name: "lint", status: "completed", conclusion: "failure" },
      ] });
    }
    if (path === "/actions/jobs/2/logs") return Response.redirect(signedLog);
    throw new Error(`Unexpected GitHub request ${path}`);
  });
  const hooks = {
    signal, log: () => {}, urls: () => {},
    agent: async (kind: "fix" | "review", prompt: string) => {
      if (kind === "review") {
        events.push(prompt.includes("purpose: push") ? "review push" : "review fix");
        return "APPROVE\nLooks good.";
      }
      assert.match(prompt, /Build diagnostic from the job log/);
      events.push("fix");
      await writeFile(source, "repaired");
      return "Finished";
    },
  };
  await runDelivery(cwd, "github", options, hooks);
  assert.deepEqual(events, ["review push", "review fix", "fix", "review push"]);
  assert.equal(await g("rev-parse", "main"), base);
  assert.equal(await git(remote, signal, "rev-parse", "main"), base);
  assert.equal(shas.length, 2);
  assert.equal(await g("show", "HEAD:source.txt"), "repaired");

  await runDelivery(cwd, "github", { ...options, commit: false, push: false, watch: false, repair: false }, hooks);
  assert.equal(requests, 1);
});

test("a blocked review leaves the remote default branch untouched", async t => {
  const { base, cwd, remote } = await checkout(t, "git@gitlab.com:team/project.git");
  t.mock.method(globalThis, "fetch", () => Promise.resolve(Response.json({ default_branch: "main" })));
  await assert.rejects(runDelivery(cwd, "gitlab", options, {
    signal, log: () => {}, urls: () => {}, agent: async () => "BLOCK\nNeeds work.",
  }), /reviewer blocked the push/);
  assert.equal(await git(remote, signal, "show-ref", "--heads"), `${base} refs/heads/main`);
});

test("delivery templates validate and GitLab picks the latest retry for a selected job", () => {
  const catalog = workflowLibrary.schema.parse({});
  assert.equal(catalogIssue(catalog), undefined);
  const github = catalog.workflows.find(workflow => workflow.kind === "github")!;
  assert.equal(workflowNodes(github).enabled("fix"), false);
  assert.equal(assessJobs([
    { id: 1, name: "build", status: "failed", web_url: "" },
    { id: 2, name: "lint", status: "failed", web_url: "" },
    { id: 3, name: "build", status: "success", web_url: "" },
  ], ["build"]).successful, true);
});

test("a hidden workflow stays callable and saved workflows can omit visibility", () => {
  const catalog = workflowLibrary.schema.parse({});
  const [parent, child] = catalog.workflows;
  assert.equal(parent.hidden, undefined);
  child.hidden = true;
  parent.steps.push({ stage: "call", enabled: true, agentId: null, targetWorkflowId: child.id,
    before: [], after: [], commands: [] });
  const saved = workflowLibrary.schema.parse(catalog);
  assert.equal(saved.workflows[1].hidden, true);
  assert.deepEqual(workflowChain(saved, saved.workflows[0]).workflows.map(workflow => workflow.id), [parent.id, child.id]);
});
