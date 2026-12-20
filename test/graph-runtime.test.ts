import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { test, type TestContext } from "node:test";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { template, workflowLibrary, type Catalog, type Command, type GraphNode, type Step, type Workflow } from "../shared/builder";
import { migrateWorkflowGraph } from "../shared/graph";
import { runInput, type Status } from "../shared/workflow";
import { createWorkflowRuns } from "../server/runs";
import { createRunHistory } from "../server/run-history";
import { git } from "../server/git";

const command = (code: string): Command => ({ executable: process.execPath, args: ["-e", code], timeoutSeconds: 10 });
const append = (value: string) => command(`require('node:fs').appendFileSync('trace', ${JSON.stringify(value)})`);
const step = (stage: Step["stage"], commands: Command[] = [], agentId: string | null = null): Step => ({ stage, enabled: true, agentId, commands, before: [], after: [] });
const node = (id: string, next: string | null, value: Step, kind: GraphNode["kind"] = "step"): GraphNode => ({ id, kind, step: value, next });
const workflow = (id: string, nodes: GraphNode[], entry = nodes[0]?.id ?? null): Workflow => ({ ...template("empty", id, id), graph: { entry, nodes } });

async function fixture(t: TestContext, workflows: Workflow[], onAgent?: (prompt: string, title: string, directory: string) => Promise<string>) {
  const home = await mkdtemp(join(tmpdir(), "paseo-graph-run-"));
  const repo = join(home, "repo"); await mkdir(repo);
  const signal = new AbortController().signal;
  const g = (...args: string[]) => git(repo, signal, ...args);
  await g("init", "-b", "feature"); await g("config", "user.name", "Graph QA"); await g("config", "user.email", "qa@example.invalid");
  await writeFile(join(repo, "initial"), "initial"); await g("add", "."); await g("commit", "-m", "Initial");
  const catalog: Catalog = { ...workflowLibrary.schema.parse({}), workflows };
  catalog.agents.forEach(agent => { agent.provider = "codex/test"; });
  const runs = createWorkflowRuns(createRunHistory(home));
  let count = 0;
  const prompts: { title: string; prompt: string }[] = [];
  const workspaceCreations: { source: { path: string }; background?: boolean }[] = [];
  const context = { paseo: { providers: { listModels: async () => ({ models: [
    { id: "test", provider: "codex", label: "Test", isDefault: true },
  ] }) }, workspaces: { create: async (options: { source: { path: string }; background?: boolean }) => { workspaceCreations.push(options); return ({ directory: options.source.path,
    agents: { create: async ({ title }: { title: string }) => ({ id: `agent-${++count}`, archive: async () => {},
      timeline: { subscribe: () => Object.assign(() => {}, { ready: Promise.resolve() }) },
      run: async (prompt: string) => { prompts.push({ title, prompt }); return { status: "idle", lastMessage: await onAgent?.(prompt, title, options.source.path) ?? "APPROVE\nDone.", final: null, error: null }; },
    }) },
  }); } } } } as unknown as PluginHandlerContext;
  t.after(async () => { await runs.dispose(); await rm(home, { recursive: true, force: true }); });
  const input = runInput.parse({ workflowId: workflows[0].id, objective: "Run graph QA", target: { kind: "directory", path: repo }, checkoutMode: "current", remote: "origin", jobs: [], waitMinutes: 1 });
  const wait = async (id: string) => {
    for (let attempt = 0; attempt < 1000; attempt++) {
      const result = (await runs.read(id)).selected!;
      if (result.finishedAt) return result;
      await pause(10);
    }
    throw new Error("Graph did not finish.");
  };
  const start = async () => wait((await runs.start(input, catalog, context, { github: false, gitlab: false })).id);
  return { repo, home, catalog, context, runs, input, start, wait, prompts, workspaceCreations, g };
}

function succeeded(result: Status) { assert.equal(result.phase, "succeeded", result.messages.join("\n")); }

test("a Planner edit in its chat cannot change the working checkout before the next node", async t => {
  const plan = node("plan", "check", step("plan", [], "planner"));
  const check = node("check", null, step("check", [command("if (require('node:fs').existsSync('accidental-edit')) process.exit(1)")]));
  const f = await fixture(t, [workflow("isolated-plan", [plan, check])], async (_prompt, _title, directory) => {
    assert.notEqual(directory, f.repo);
    await writeFile(join(directory, "accidental-edit"), "wrong stage");
    return "Plan the task in the next stage.";
  });
  const result = await f.start();
  assert.equal(result.phase, "failed");
  assert.match(result.messages.at(-1) ?? "", /planner changed its isolated checkout/);
  await assert.rejects(readFile(join(f.repo, "accidental-edit")), { code: "ENOENT" });
});

test("real graph runner follows node connections rather than array/stage order with repeated checks", async t => {
  const first = node("first", "second", step("check", [append("a")]));
  const second = node("second", "last", step("check", [append("b")]));
  const last = node("last", null, step("check", [command("require('node:assert/strict').equal(require('node:fs').readFileSync('trace','utf8'),'ab')")]));
  const f = await fixture(t, [workflow("ordered", [last, second, first], "first")]);
  succeeded(await f.start()); assert.equal(await readFile(join(f.repo, "trace"), "utf8"), "ab");
});

test("custom nodes run an existing agent, commands, and before and after hooks", async t => {
  const custom = node("custom", "verify", { ...step("custom", [append("c")], "implementer"),
    instructions: "Inspect the task as a reusable node.", before: ["before"], after: ["after"] });
  const verify = node("verify", null, step("check", [command("require('node:assert/strict').equal(require('node:fs').readFileSync('trace','utf8'),'abcd')")]));
  const f = await fixture(t, [workflow("custom-flow", [custom, verify])], async (prompt, _title, directory) => {
    assert.match(prompt, /Inspect the task as a reusable node/);
    await writeFile(join(directory, "agent-result"), "done");
    const { appendFile } = await import("node:fs/promises");
    await appendFile(join(directory, "trace"), "b");
    return "Agent finished";
  });
  f.catalog.hooks.push({ id: "before", name: "Before", enabled: true, command: append("a") },
    { id: "after", name: "After", enabled: true, command: append("d") });
  succeeded(await f.start());
  assert.equal(await readFile(join(f.repo, "trace"), "utf8"), "abcd");
  assert.equal(f.prompts.length, 1);
});

test("condition false branches to a mid-graph workflow call and returns through call hooks before caller next", async t => {
  const gate = { ...node("gate", "not-taken", step("check", [command("process.exit(1)")]), "condition"), failure: "call" };
  const call = node("call", "after", { ...step("call"), targetWorkflowId: "child", before: ["before-call"], after: ["after-call"] });
  const parent = workflow("parent", [gate, node("not-taken", "after", step("check", [append("wrong")])), call, node("after", null, step("check", [append("after")]))]);
  const child = workflow("child", [node("work", null, step("check", [append("child")]))]);
  const f = await fixture(t, [parent, child]);
  f.catalog.hooks = [{ id: "before-call", name: "Before", enabled: true, command: append("before") }, { id: "after-call", name: "After", enabled: true, command: append("hook") }];
  succeeded(await f.start()); assert.equal(await readFile(join(f.repo, "trace"), "utf8"), "beforechildhookafter");
});

test("graph verification failure reaches explicit bounded retry and a repeated-stage agent configuration", async t => {
  const check = { ...node("check", null, step("check", [command("const f=require('node:fs'); if(!f.existsSync('fixed')){ console.error('needs repair'); process.exit(1); }")])), failure: "retry" };
  const retry = { ...node("retry", "fix", step("check"), "retry"), maxVisits: 1 };
  const fix = node("fix", "check", step("fix", [], "fixer"));
  const f = await fixture(t, [workflow("repair", [check, retry, fix])], async (prompt, _title, directory) => {
    assert.match(prompt, /needs repair/); await writeFile(join(directory, "fixed"), "fixed"); return "Repaired";
  });
  succeeded(await f.start()); assert.equal(f.prompts.length, 1); assert.match(f.prompts[0].title, /fix/);
});

test("repeated fetch and plan nodes retain node identities, distinct configs, and reference context", async t => {
  const f = await fixture(t, [workflow("references", [node("first", "second", step("fetch", [], "fetcher")), node("second", "plan", step("fetch", [], "second-fetcher")), node("plan", null, step("plan", [], "planner"))])], async (prompt, title) => {
    if (title.includes("first")) { assert.match(prompt, /FIRST CONFIG/); return JSON.stringify({ source: "Jira", id: "PROJ-1", description: "First issue" }); }
    if (title.includes("second")) { assert.match(prompt, /SECOND CONFIG/); return JSON.stringify({ source: "Jira", id: "PROJ-2", description: "Second issue" }); }
    assert.match(prompt, /PROJ-1/); assert.match(prompt, /PROJ-2/); return "Plan both issues.";
  });
  f.catalog.agents.find(agent => agent.id === "fetcher")!.instructions = "FIRST CONFIG";
  f.catalog.agents.push({ ...f.catalog.agents.find(agent => agent.id === "fetcher")!, id: "second-fetcher", name: "Second fetcher", instructions: "SECOND CONFIG" });
  const result = await f.start(); succeeded(result);
  assert.deepEqual(result.references?.map(ref => [ref.nodeId, ref.id]), [["first", "PROJ-1"], ["second", "PROJ-2"]]);
  assert.deepEqual(result.agents.map(agent => agent.nodeId), ["first", "second", "plan"]);
  assert.ok(f.workspaceCreations.length > 0);
  assert.ok(f.workspaceCreations.every(workspace => workspace.background === false));
});

test("stopped graph resumes its saved node after reload without replaying earlier commands", async t => {
  const f = await fixture(t, [workflow("resume", [node("once", "slow", step("check", [append("once")])),
    node("slow", "end", step("check", [command("const f=require('node:fs'); f.writeFileSync('started','yes'); if(!f.existsSync('allow'))setTimeout(()=>{},20000)")])),
    node("end", null, step("check", [append("end")]))])]);
  const started = await f.runs.start(f.input, f.catalog, f.context, { github: false, gitlab: false });
  for (let index = 0; index < 500; index++) { if (await readFile(join(f.repo, "started"), "utf8").catch(() => "")) break; await pause(10); }
  f.runs.stop(started.id); const cancelled = await f.wait(started.id); assert.equal(cancelled.phase, "cancelled");
  await f.runs.dispose();
  await writeFile(join(f.repo, "allow"), "yes");
  const restarted = createWorkflowRuns(createRunHistory(f.home)); t.after(() => restarted.dispose());
  assert.deepEqual((await restarted.read(started.id)).selected?.rerunInput, runInput.parse({ ...f.input, parameters: {} }));
  await restarted.resume(started.id, f.catalog, f.context, { github: false, gitlab: false });
  let result: Status | null = null;
  for (let index = 0; index < 500; index++) { result = (await restarted.read(started.id)).selected; if (result?.finishedAt) break; await pause(10); }
  succeeded(result!); assert.equal(await readFile(join(f.repo, "trace"), "utf8"), "onceend");
});

test("migrated automatic Default stays local with disabled Git integrations", async t => {
  const migrated = migrateWorkflowGraph(template("default", "default", "Default"));
  for (const item of migrated.graph!.nodes) {
    if (item.kind === "step" && !["check", "final", "call"].includes(item.step.stage)) item.step.enabled = false;
  }
  const f = await fixture(t, [migrated]);
  const result = await f.start(); succeeded(result);
  assert.equal(result.mergeRequestUrl, undefined); assert.equal(result.pipelineUrl, undefined);
  assert.equal(await f.g("branch", "--show-current"), "feature");
});

test("a standalone Branch node creates a feature branch without committing or pushing", async t => {
  const f = await fixture(t, [workflow("branch-only", [node("branch", null, step("branch"))])]);
  await f.g("branch", "-m", "main"); await f.g("remote", "add", "origin", "https://github.com/fixture/repo.git");
  const prior = process.env.GH_TOKEN; process.env.GH_TOKEN = "fixture";
  t.after(() => { if (prior === undefined) delete process.env.GH_TOKEN; else process.env.GH_TOKEN = prior; });
  let requests = 0;
  t.mock.method(globalThis, "fetch", async (url: URL | string) => {
    assert.equal(new URL(url).pathname, "/repos/fixture/repo"); requests++;
    return Response.json({ default_branch: "main" });
  });
  const head = await f.g("rev-parse", "HEAD");
  const started = await f.runs.start(f.input, f.catalog, f.context, { github: true, gitlab: false });
  succeeded(await f.wait(started.id));
  assert.match(await f.g("branch", "--show-current"), /^paseo\/github-/);
  assert.equal(await f.g("rev-parse", "HEAD"), head); assert.equal(requests, 1);
});

test("automatic graph fallback preserves each independent called local workflow", async t => {
  const parent = workflow("parent", [node("one", "two", { ...step("call"), routes: { fallback: "first" } }), node("two", null, { ...step("call"), targetWorkflowId: "second" })]);
  parent.autoRoute = true;
  const f = await fixture(t, [parent, workflow("first", [node("write", null, step("check", [append("a")]))]), workflow("second", [node("write", null, step("check", [append("b")]))])]);
  succeeded(await f.start()); assert.equal(await readFile(join(f.repo, "trace"), "utf8"), "ab");
});

test("a migrated reviewer checkout edit is fatal across retry and parent call-failure connections", async t => {
  const child = template("default", "child", "Child"); child.autoRoute = false; child.rounds = 2;
  child.steps.forEach(item => { item.enabled = ["review", "fix", "commit"].includes(item.stage); });
  const migrated = migrateWorkflowGraph(child);
  const call = { ...node("call", null, { ...step("call"), targetWorkflowId: child.id }), failure: "recover" };
  const parent = workflow("parent", [call, node("recover", null, step("check", [append("unsafe recovery")]))]);
  const f = await fixture(t, [parent, migrated], async (_prompt, title, directory) => {
    assert.match(title, /review/);
    await writeFile(join(directory, "initial"), "illegal reviewer edit");
    return "APPROVE\nLooks fine.";
  });
  const head = await f.g("rev-parse", "HEAD");
  const result = await f.start();
  assert.equal(result.phase, "failed"); assert.match(result.messages.at(-1) ?? "", /reviewer changed the checkout/);
  assert.equal(f.prompts.length, 1, "The retry fixer must not accept the mutated checkout as its new baseline.");
  assert.equal(await f.g("rev-parse", "HEAD"), head, "Delivery must never commit after the invariant breach.");
  await assert.rejects(readFile(join(f.repo, "trace")), { code: "ENOENT" }, "Parent call-failure edge cannot swallow the invariant breach.");
});

test("an agent HEAD or branch change is fatal rather than a recoverable graph node failure", async t => {
  const plan = { ...node("plan", null, step("plan", [], "planner")), failure: "recover" };
  const f = await fixture(t, [workflow("branch-guard", [plan, node("recover", null, step("check", [append("unsafe")]))])], async (_prompt, _title, directory) => {
    await git(directory, new AbortController().signal, "switch", "-c", "wrong-branch"); return "Plan";
  });
  const result = await f.start(); assert.equal(result.phase, "failed");
  assert.match(result.messages.at(-1) ?? "", /planner changed its isolated checkout/);
  await assert.rejects(readFile(join(f.repo, "trace")), { code: "ENOENT" });
});

test("a delivery tree mismatch cannot be swallowed by commit or caller failure edges", async t => {
  const verify = node("verified", "condition", step("check"));
  const condition = node("condition", "commit", step("check", [command("require('node:fs').writeFileSync('initial','changed after verification')")]), "condition");
  const commit = { ...node("commit", null, step("commit")), failure: "recover" };
  const child = workflow("child", [verify, condition, commit, node("recover", null, step("check", [append("unsafe child recovery")]))]);
  const parent = workflow("parent", [{ ...node("call", null, { ...step("call"), targetWorkflowId: "child" }), failure: "recover" }, node("recover", null, step("check", [append("unsafe parent recovery")]))]);
  const f = await fixture(t, [parent, child]); const head = await f.g("rev-parse", "HEAD");
  const result = await f.start(); assert.equal(result.phase, "failed");
  assert.match(result.messages.at(-1) ?? "", /staged files differ from the verified checkout/);
  assert.equal(await f.g("rev-parse", "HEAD"), head);
  await assert.rejects(readFile(join(f.repo, "trace")), { code: "ENOENT" });
});

test("planning after a review cannot replace the reviewed tree with unreviewed condition edits", async t => {
  const nodes = [node("review", "condition", step("review", [], "reviewer")),
    node("condition", "plan", step("check", [command("require('node:fs').writeFileSync('initial','unreviewed change')")]), "condition"),
    node("plan", "commit", step("plan", [], "planner")), node("commit", null, step("commit"))];
  const f = await fixture(t, [workflow("review-baseline", nodes)], async (_prompt, title) => title.includes("review") && !title.includes("plan") ? "APPROVE\nReviewed initial tree." : "Plan without editing.");
  const head = await f.g("rev-parse", "HEAD"); const result = await f.start();
  assert.equal(result.phase, "failed");
  assert.match(result.messages.at(-1) ?? "", /staged files differ from the verified checkout/);
  assert.equal(await f.g("rev-parse", "HEAD"), head);
  assert.equal(f.prompts.length, 2, "Read-only planning still runs; it must preserve the prior reviewed tree.");
});

test("a graph push checkpoint survives interruption in its after hook without a second push or approval", async t => {
  const push = node("push", null, { ...step("push"), after: ["after-push"] });
  const f = await fixture(t, [workflow("push-once", [push])]);
  const signal = new AbortController().signal;
  const remote = join(f.home, "remote.git");
  await f.g("clone", "--bare", f.repo, remote);
  await f.g("remote", "add", "origin", "git@github.com:fixture/repo.git");
  const pushCount = join(f.home, "push-count"); const afterStarted = join(f.home, "after-started");
  const ssh = join(f.home, "ssh.cjs");
  await writeFile(ssh, `const {spawnSync}=require('node:child_process'); const cmd=process.argv.find(v=>/^git-(upload|receive)-pack /.test(v));
    if(!cmd)process.exit(2); const kind=cmd.match(/^git-(upload|receive)-pack /)[1];
    if(kind==='receive')require('node:fs').appendFileSync(${JSON.stringify(pushCount)},'push\\n');
    const r=spawnSync('git',[kind+'-pack',${JSON.stringify(remote)}],{stdio:'inherit'});process.exit(r.status??1);`);
  const quote = (text: string) => "'" + text.replace(/'/g, "'\\''") + "'";
  const environment = { GH_TOKEN: "fixture", GIT_SSH_COMMAND: `${quote(process.execPath)} ${quote(ssh)}`, GIT_SSH_VARIANT: "simple" };
  for (const [key, value] of Object.entries(environment)) {
    const prior = process.env[key]; process.env[key] = value;
    t.after(() => { if (prior === undefined) delete process.env[key]; else process.env[key] = prior; });
  }
  t.mock.method(globalThis, "fetch", async () => Response.json({ default_branch: "main" }));
  f.catalog.hooks = [{ id: "after-push", name: "Pause after push", enabled: true,
    command: command(`require('node:fs').writeFileSync(${JSON.stringify(afterStarted)},'started');setTimeout(()=>{},20000)`) }];
  const started = await f.runs.start(f.input, f.catalog, f.context, { github: true, gitlab: false });
  let approval: Status | null = null;
  for (let index = 0; index < 500; index++) { approval = (await f.runs.read(started.id)).selected; if (approval?.phase === "approval") break; await pause(10); }
  assert.equal(approval?.phase, "approval", approval?.messages.join("\n"));
  f.runs.approvePush(started.id, approval!.approvalGateId!);
  for (let index = 0; index < 500; index++) { if (await readFile(afterStarted, "utf8").catch(() => "")) break; await pause(10); }
  assert.equal(await readFile(afterStarted, "utf8"), "started");
  f.runs.stop(started.id); const cancelled = await f.wait(started.id); assert.equal(cancelled.phase, "cancelled");
  await f.runs.dispose();
  const restarted = createWorkflowRuns(createRunHistory(f.home)); t.after(() => restarted.dispose());
  await restarted.resume(started.id, f.catalog, f.context, { github: true, gitlab: false });
  let result: Status | null = null;
  for (let index = 0; index < 500; index++) {
    result = (await restarted.read(started.id)).selected;
    assert.notEqual(result?.phase, "approval", "Completed push must not ask for approval again.");
    if (result?.finishedAt) break; await pause(10);
  }
  succeeded(result!);
  assert.equal(await readFile(pushCount, "utf8"), "push\n");
  assert.equal(await git(remote, signal, "rev-parse", "refs/heads/feature"), await f.g("rev-parse", "HEAD"));
});
