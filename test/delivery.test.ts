import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { PaseoAgentRunResult, PaseoAgentTimelineEvent, PaseoWorkspaceAgentCreateOptions } from "@getpaseo/client";
import { runInput, type DeliveryOptions } from "../shared/workflow";
import { catalogIssue, workflowAvailable, workflowChain, workflowLaunchIssue, workflowLibrary, workflowNodes } from "../shared/builder";
import { runDelivery } from "../server/delivery";
import { git } from "../server/git";
import { assessJobs } from "../server/gitlab";
import { createRunHistory } from "../server/run-history";
import { createWorkflowRuns } from "../server/runs";

const signal = new AbortController().signal;
const options: DeliveryOptions = {
  title: "Workflows test", commitMessage: "Update the fixture", remote: "origin", jobs: ["build"], waitMinutes: 1,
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

test("the main workflow pushes before the PR workflow opens the PR and repairs selected CI jobs", async t => {
  const { base, cwd, g, remote, signedLog, source } = await checkout(t, "git@github.com:team/project.git");
  const events: string[] = [];
  const shas: string[] = [];
  const pr = { number: 7, html_url: "https://github.com/team/project/pull/7" };
  let requests = 0;
  let branch = "";
  let description = "Reviewer notes.\n\n- [ ] Verify the fixture.";
  const updates: string[] = [];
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
    if (path === "/pulls/7") {
      if (init?.method === "PATCH") {
        description = JSON.parse(String(init.body)).body;
        updates.push(description);
      } else {
        assert.equal(init?.method, "GET");
      }
      const sha = await git(remote, signal, "rev-parse", `refs/heads/${branch}`);
      return Response.json({ body: description, head: { sha }, state: "open" });
    }
    if (path === "/actions/runs") {
      const sha = await git(remote, signal, "rev-parse", `refs/heads/${branch}`);
      assert.equal(url.searchParams.get("head_sha"), sha);
      assert.equal(url.searchParams.get("branch"), branch);
      assert.match(description, new RegExp(sha.slice(0, 12)));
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
  const initial = await runDelivery(cwd, "default", { ...options, mergeRequest: false, watch: false, repair: false }, hooks);
  assert.ok(initial.pushed);
  assert.equal(requests, 0);
  assert.equal(await g("log", "-1", "--format=%s"), options.commitMessage);
  await runDelivery(cwd, "github", options, { ...hooks, pushed: initial.pushed });
  assert.deepEqual(events, ["review push", "review fix", "fix", "review push"]);
  assert.equal(await g("rev-parse", "main"), base);
  assert.equal(await git(remote, signal, "rev-parse", "main"), base);
  assert.equal(shas.length, 2);
  assert.equal(await g("show", "HEAD:source.txt"), "repaired");
  assert.equal(await g("log", "-1", "--format=%s"), "Fix GitHub CI (attempt 1): build");
  assert.equal(updates.length, 2);
  assert.match(updates[0], /Update the fixture/);
  assert.match(updates[1], /Fix GitHub CI \(attempt 1\): build/);
  assert.match(updates[1], /source\.txt/);
  assert.ok(updates[1].startsWith("Reviewer notes.\n\n- [ ] Verify the fixture."));
  assert.equal(updates[1].match(/paseo-workflows:description:start/g)?.length, 1);

  await runDelivery(cwd, "github", { ...options, commit: false, push: false, watch: false, repair: false }, hooks);
  assert.equal(requests, 1);
  assert.equal(updates.length, 2);
});

test("an existing GitLab MR receives only pushed changes and can opt out of updates", async t => {
  const { cwd, remote, g } = await checkout(t, "git@gitlab.com:team/project.git");
  await g("switch", "-c", "existing-mr");
  const branch = "refs/heads/existing-mr";
  const notes = "Keep these release notes.\r\n\r\n- [ ] Check rollout.";
  let description = notes;
  let writes = 0;
  t.mock.method(globalThis, "fetch", async (input: URL, init?: RequestInit) => {
    const url = new URL(input);
    assert.equal(url.origin, "https://gitlab.com");
    const path = url.pathname.slice("/api/v4/projects/team%2Fproject".length);
    if (!path) return Response.json({ default_branch: "main" });
    if (path === "/merge_requests") {
      assert.equal(init?.method, "GET");
      assert.equal(url.searchParams.get("source_branch"), "existing-mr");
      await writeFile(join(cwd, "local-only.md"), "Uncommitted");
      return Response.json([{ iid: 3, web_url: "https://gitlab.com/team/project/-/merge_requests/3",
        source_project_id: 1, target_project_id: 1 }]);
    }
    if (path === "/merge_requests/3") {
      if (init?.method === "PUT") {
        description = JSON.parse(String(init.body)).description;
        writes++;
      } else {
        assert.equal(init?.method, "GET");
      }
      return Response.json({ description, sha: await git(remote, signal, "rev-parse", branch), state: "opened" });
    }
    throw new Error(`Unexpected GitLab request ${path}`);
  });
  const settings = { ...options, watch: false, repair: false, review: false };
  const hooks = { signal, log: () => {}, urls: () => {}, agent: async () => "APPROVE" };
  await runDelivery(cwd, "gitlab", settings, hooks);
  assert.equal(writes, 1);
  assert.ok(description.startsWith(notes));
  assert.match(description, /source\.txt/);
  assert.match(description, /Update the fixture/);
  assert.doesNotMatch(description, /local-only\.md/);
  await runDelivery(cwd, "gitlab", { ...settings, commit: false, updateDescription: false }, hooks);
  assert.equal(writes, 1);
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

test("project workflows can call global workflows or workflows in the same project", () => {
  const catalog = workflowLibrary.schema.parse({});
  const [global, project] = catalog.workflows;
  project.projectId = "design";
  assert.equal(workflowAvailable(global), true);
  assert.equal(workflowAvailable(project), false);
  assert.equal(workflowAvailable(project, "other"), false);
  assert.equal(workflowAvailable(project, "design"), true);
  global.steps.push({ stage: "call", enabled: true, agentId: null, targetWorkflowId: project.id, before: [], after: [], commands: [] });
  assert.match(catalogIssue(catalog) ?? "", /its own project/);
  global.projectId = "design";
  assert.equal(catalogIssue(catalog), undefined);
  const chain = workflowChain(catalog, global).workflows;
  assert.match(workflowLaunchIssue(chain) ?? "", /Enable Push/);
  workflowNodes(global).get("push")!.enabled = true;
  assert.equal(workflowLaunchIssue(chain), undefined);
});

test("runs default to a worktree, can use the current checkout, and share a persistent history", async t => {
  const directory = await mkdtemp(join(tmpdir(), "paseo-run-scope-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const repo = join(directory, "project");
  const plain = join(directory, "plain");
  await mkdir(repo);
  await mkdir(plain);
  const g = (...args: string[]) => git(repo, signal, ...args);
  await g("init", "-b", "main");
  await g("config", "user.name", "Test");
  await g("config", "user.email", "test@example.invalid");
  await g("commit", "--allow-empty", "-m", "Initial");
  const plainPath = await realpath(plain);
  const repoPath = await realpath(repo);
  const catalog = workflowLibrary.schema.parse({});
  const workflow = catalog.workflows[0];
  workflow.steps = [{
    stage: "check", enabled: true, agentId: null, before: [], after: [],
    commands: [{ executable: process.execPath, args: ["-e", "require('node:fs').writeFileSync('result.md', 'done')"], timeoutSeconds: 10 }],
  }];
  const project = { projectId: "demo", projectRootPath: repo, projectDisplayName: "Demo" };
  const context = { paseo: { projects: { list: async () => ({ projects: [project] }) } } } as PluginHandlerContext;
  const runs = createWorkflowRuns(createRunHistory(directory));
  t.after(runs.dispose);
  const options = { workflowId: workflow.id, objective: "Write a file", remote: "origin", jobs: [], waitMinutes: 1 };
  workflow.projectId = project.projectId;
  const plainInput = runInput.parse({ ...options, target: { kind: "directory", path: plain } });
  await assert.rejects(runs.start(plainInput, catalog, context), /only in its Paseo project/);
  const projectInput = runInput.parse({ ...options, target: { kind: "project", projectId: project.projectId } });
  const finish = async (id: string) => {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      const { selected } = await runs.read(id);
      if (selected?.finishedAt) {
        assert.equal(selected.phase, "succeeded", selected.messages.join("\n"));
        return selected;
      }
      await pause(30);
    }
    throw new Error("Workflow did not finish");
  };
  const isolated = await finish((await runs.start(projectInput, catalog, context)).id);
  assert.equal(isolated.checkoutMode, "worktree");
  assert.notEqual(isolated.checkout, repoPath);
  assert.equal(await readFile(join(isolated.checkout!, "result.md"), "utf8"), "done");
  const isolatedParent = join(isolated.checkout!, "..");
  t.after(() => rm(isolatedParent, { recursive: true, force: true }));
  await assert.rejects(readFile(join(repo, "result.md")), { code: "ENOENT" });

  const current = await finish((await runs.start({ ...projectInput, checkoutMode: "current" }, catalog, context)).id);
  assert.equal(current.checkout, repoPath);
  assert.equal(await readFile(join(repo, "result.md"), "utf8"), "done");
  delete workflow.projectId;
  const local = await finish((await runs.start(plainInput, catalog, context)).id);
  assert.equal(local.checkout, plainPath);
  assert.equal(await readFile(join(plain, "result.md"), "utf8"), "done");
  await runs.dispose();

  const restarted = createWorkflowRuns(createRunHistory(directory));
  assert.deepEqual((await restarted.read()).runs.map(run => run.id), [local.id, current.id, isolated.id]);
  await restarted.dispose();
});

test("a stopped or failed agent can continue in the same chat, and a paused run can be cancelled", async t => {
  const directory = await mkdtemp(join(tmpdir(), "paseo-continue-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const work = join(directory, "work");
  await mkdir(work);
  const workflowLibraryValues = workflowLibrary.schema.parse({});
  const workflow = workflowLibraryValues.workflows[0];
  workflowLibraryValues.agents[0].provider = "codex/test";
  workflow.steps = [
    { stage: "plan", enabled: true, agentId: "planner", before: [], after: [], commands: [] },
    {
      stage: "check", enabled: true, agentId: null, before: [], after: [],
      commands: [{ executable: process.execPath, args: ["-e", "require('node:fs').writeFileSync('continued.txt', 'done')"], timeoutSeconds: 10 }],
    },
  ];
  type TurnEvent = Extract<PaseoAgentTimelineEvent["event"], { type: "turn_started" | "turn_canceled" | "turn_failed" }>;
  let listener: ((entry: { event: TurnEvent }) => void) | undefined;
  const emit = (event: TurnEvent) => listener?.({ event });
  const pendingTurn = () => {
    let resolve!: (result: PaseoAgentRunResult) => void;
    const promise = new Promise<PaseoAgentRunResult>(done => { resolve = done; });
    return { promise, resolve };
  };
  let wait = pendingTurn();
  const result = (message: string): PaseoAgentRunResult => ({ status: "idle", lastMessage: message, error: null, final: null });
  let created = 0;
  let archived = 0;
  let checkedTurns = 0;
  const mockAgent = {
    id: "same-chat",
    timeline: {
      subscribe(next: typeof listener) {
        listener = next;
        return Object.assign(() => { listener = undefined; }, { ready: Promise.resolve() });
      },
    },
    run() {
      emit({ type: "turn_started", provider: "codex" });
      return this.waitForFinish();
    },
    waitForFinish() {
      checkedTurns++;
      return wait.promise;
    },
    async archive() { archived++; },
  };
  const context = { paseo: { workspaces: { create: async () => ({
    directory: work,
    agents: { create: async ({ config }: PaseoWorkspaceAgentCreateOptions) => {
      assert.deepEqual(config, { provider: "codex/test", modeId: "auto", options: { sandbox_mode: "read-only" } });
      created++;
      return mockAgent;
    } },
  }) } } } as unknown as PluginHandlerContext;
  const runs = createWorkflowRuns(createRunHistory(directory));
  t.after(runs.dispose);
  const input = runInput.parse({ workflowId: workflow.id, target: { kind: "directory", path: work },
    objective: "Exercise the native chat", remote: "origin", jobs: [], waitMinutes: 1 });
  const poll = { timeout: 5000, interval: 10 };
  const run = await runs.start(input, workflowLibraryValues, context);
  await assert.rejects(readFile(join(work, "continued.txt")), { code: "ENOENT" });
  await waitUntil(() => checkedTurns === 1);

  emit({ type: "turn_canceled", provider: "codex", reason: "interrupted" });
  wait.resolve(result("A stale partial response from before the stop"));
  assert.equal((await runs.read(run.id)).selected?.phase, "agent_stopped");
  assert.equal((await runs.read(run.id)).selected?.agents[0].phase, "stopped");
  assert.equal(archived, 0);
  await assert.rejects(readFile(join(work, "continued.txt")), { code: "ENOENT" });

  wait = pendingTurn();
  emit({ type: "turn_started", provider: "codex" });
  await waitUntil(() => checkedTurns === 2);
  emit({ type: "turn_failed", provider: "codex", error: "Provider needs attention" });
  wait.resolve({ status: "error", final: null, lastMessage: null, error: "Provider needs attention" });
  const failed = (await runs.read(run.id)).selected;
  assert.equal(failed?.phase, "agent_failed");
  assert.equal(failed?.agents[0].detail, "Provider needs attention");
  assert.equal(failed?.finishedAt, undefined);
  assert.equal(archived, 0);

  wait = pendingTurn();
  emit({ type: "turn_started", provider: "codex" });
  await waitUntil(() => checkedTurns === 3);
  wait.resolve(result("A new response after fixing the agent"));
  await waitUntil(async () => (await runs.read(run.id)).selected?.phase === "succeeded");
  assert.equal(await readFile(join(work, "continued.txt"), "utf8"), "done");
  assert.equal(created, 1);
  assert.equal(listener, undefined);

  wait = pendingTurn();
  const second = await runs.start(input, workflowLibraryValues, context);
  await waitUntil(() => checkedTurns === 4);
  emit({ type: "turn_canceled", provider: "codex", reason: "interrupted" });
  wait.resolve(result("Another canceled turn"));
  assert.equal(runs.stop(second.id).phase, "stopping");
  await waitUntil(async () => (await runs.read(second.id)).selected?.phase === "cancelled");
  assert.equal(archived, 1);
  assert.equal(listener, undefined);

  async function waitUntil(condition: () => boolean | Promise<boolean>) {
    const deadline = Date.now() + poll.timeout;
    while (!await condition()) {
      if (Date.now() >= deadline) assert.fail("Timed out waiting for workflow or agent state");
      await pause(poll.interval);
    }
  }
});
