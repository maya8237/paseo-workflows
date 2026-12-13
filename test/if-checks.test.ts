import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import type { PaseoAgentRunResult, PaseoAgentTimelineEvent } from "@getpaseo/client";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { workflowLibrary, workflowNodes, type Command, type IfCheck } from "../shared/builder";
import { runInput } from "../shared/workflow";
import { git } from "../server/git";
import { createRunHistory } from "../server/run-history";
import { createWorkflowRuns } from "../server/runs";

const command = (script: string, ...args: string[]): Command =>
  ({ executable: process.execPath, args: ["-e", script, ...args], timeoutSeconds: 5 });

const check = (id: string, executable: Command, overrides: Partial<IfCheck> = {}): IfCheck =>
  ({ id, name: id, enabled: true, allowFailure: false, before: [], after: [], command: executable, ...overrides });

async function fixture(t: TestContext) {
  const temporary = await mkdtemp(join(tmpdir(), "paseo-if-test-"));
  const repo = join(temporary, "repo");
  const runs = createWorkflowRuns(createRunHistory(temporary));
  t.after(async () => {
    await runs.dispose();
    await rm(temporary, { recursive: true, force: true });
  });
  await mkdir(join(repo, "package"), { recursive: true });
  const gitAt = (cwd: string, ...args: string[]) => git(cwd, new AbortController().signal, ...args);
  const g = (...args: string[]) => gitAt(repo, ...args);
  await g("init", "-b", "main");
  await g("config", "user.name", "If test");
  await g("config", "user.email", "test@example.invalid");
  await writeFile(join(repo, "package", "tracked.txt"), "from HEAD");
  await g("add", ".");
  await g("commit", "-m", "Initial");
  const base = await g("rev-parse", "HEAD");
  const catalog = workflowLibrary.schema.parse({});
  catalog.agents.find(agent => agent.id === "implementer")!.provider = "codex/test";
  const workflow = catalog.workflows.find(candidate => candidate.id === "default")!;
  for (const step of workflow.steps) step.enabled = ["implement", "check", "commit"].includes(step.stage);
  const implement = workflowNodes(workflow).get("implement")!;
  const verify = workflowNodes(workflow).get("check")!;
  const input = runInput.parse({
    workflowId: workflow.id, target: { kind: "directory", path: repo }, checkoutMode: "current",
    objective: "Write a clean, formatted result", remote: "origin", jobs: [], waitMinutes: 1,
  });
  return { temporary, repo, base, g, gitAt, catalog, workflow, implement, verify, input, runs };
}

function nativeAgent(run: (prompt: string, cwd: string) => Promise<string>) {
  let created = 0;
  let archived = 0;
  let listener: ((entry: { event: PaseoAgentTimelineEvent["event"] }) => void) | undefined;
  const context = {
    paseo: {
      providers: { listModels: async () => ({ models: [
        { id: "test", provider: "codex", label: "Test", isDefault: true },
      ] }) },
      workspaces: {
        create: async ({ source }: { source: { path: string } }) => ({
          directory: source.path,
          agents: {
            create: async () => {
              created++;
              return {
                id: "implementer-chat",
                timeline: {
                  subscribe(next: typeof listener) {
                    listener = next;
                    return Object.assign(() => { listener = undefined; }, { ready: Promise.resolve() });
                  },
                },
                async run(prompt: string): Promise<PaseoAgentRunResult> {
                  listener?.({ event: { type: "turn_started", provider: "codex" } });
                  return { status: "idle", lastMessage: await run(prompt, source.path), error: null, final: null };
                },
                async archive() { archived++; },
              };
            },
          },
        }),
      },
    },
  } as unknown as PluginHandlerContext;
  return { context, created: () => created, archived: () => archived, subscribed: () => Boolean(listener) };
}

async function completed(runs: ReturnType<typeof createWorkflowRuns>, id: string) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const { selected } = await runs.read(id);
    if (selected?.finishedAt || selected?.phase === "agent_failed") {
      assert.equal(selected.phase, "succeeded", selected.messages.join("\n"));
      return selected;
    }
    await pause(15);
  }
  assert.fail("If workflow did not finish");
}

test("required If results retry in one Implementer chat and recheck earlier passes before committing", async t => {
  const { temporary, repo, base, g, catalog, implement, verify, input, runs } = await fixture(t);
  const trace = join(temporary, "verified");
  const afterTrace = join(temporary, "implement-after");
  catalog.hooks.push({
    id: "prepare-result", name: "Prepare result", enabled: true,
    command: command(`
      const fs = require('node:fs');
      fs.appendFileSync(process.argv[1], 'after\\n');
      fs.writeFileSync('result.txt', fs.readFileSync('raw.txt'));
      fs.unlinkSync('raw.txt');
    `, afterTrace),
  });
  implement.after = ["prepare-result"];
  verify.commands = [command("require('node:fs').writeFileSync(process.argv[1], 'verified')", trace)];
  implement.ifChecks = [
    check("format", command(
      "if (!require('node:fs').readFileSync('result.txt', 'utf8').startsWith('formatted')) { console.error('FORMAT100: format the result'); process.exit(1); }",
    ), { instructions: "Use the existing formatter." }),
    check("lint", command(
      "if (!require('node:fs').readFileSync('result.txt', 'utf8').endsWith('clean')) { console.error('LINT100: remove debug statement'); process.exit(1); }",
    ), { instructions: "Preserve the user-facing output." }),
  ];
  const prompts: string[] = [];
  const outputs = ["formatted debug", "unformatted clean", "formatted clean"];
  const agent = nativeAgent(async (prompt, cwd) => {
    const turn = prompts.length;
    assert.equal(cwd, await realpath(repo));
    assert.equal(await g("rev-parse", "HEAD"), base);
    await assert.rejects(readFile(trace), { code: "ENOENT" });
    prompts.push(prompt);
    assert.ok(turn < outputs.length, "Unexpected extra Implementer turn");
    await writeFile(join(cwd, "raw.txt"), outputs[turn]);
    return "Changes ready for checks";
  });
  const started = await runs.start(input, catalog, agent.context);
  const result = await completed(runs, started.id);
  assert.equal(prompts.length, 3);
  assert.match(prompts[1], /LINT100: remove debug statement/);
  assert.match(prompts[1], /Preserve the user-facing output/);
  assert.match(prompts[2], /FORMAT100: format the result/);
  assert.match(prompts[2], /Use the existing formatter/);
  assert.equal(agent.created(), 1);
  assert.equal(agent.subscribed(), false);
  assert.equal(result.agents.length, 1);
  assert.equal(result.agents[0].id, "implementer-chat");
  assert.equal(await readFile(afterTrace, "utf8"), "after\nafter\nafter\n");
  assert.equal(await readFile(trace, "utf8"), "verified");
  assert.equal(await g("show", "HEAD:result.txt"), "formatted clean");
});

test("an allowed If failure runs configured hooks and continues without another agent turn", async t => {
  const { temporary, repo, g, catalog, implement, input, runs } = await fixture(t);
  const trace = join(temporary, "hooks");
  const append = "require('node:fs').appendFileSync(process.argv[1], process.argv[2])";
  catalog.hooks.push(
    { id: "prepare", name: "Prepare", enabled: true, command: command(append, trace, "prepare\n") },
    { id: "clean", name: "Clean", enabled: true, command: command(append, trace, "clean\n") },
  );
  implement.ifChecks = [
    check("lint", command(`${append}; console.error('Advisory lint failure'); process.exit(1)`,
      trace, "check\n"), { before: ["prepare"], after: ["clean"], allowFailure: true }),
  ];
  let turns = 0;
  const agent = nativeAgent(async () => {
    assert.equal(++turns, 1, "An allowed failure retried the agent");
    await writeFile(join(repo, "result.txt"), "ship");
    return "Completed";
  });
  const started = await runs.start(input, catalog, agent.context);
  const result = await completed(runs, started.id);
  assert.match(result.messages.join("\n"), /Advisory lint failure/);
  assert.equal(await readFile(trace, "utf8"), "prepare\ncheck\nclean\n");
  assert.equal(await g("show", "HEAD:result.txt"), "ship");
});

test("stopping a run aborts its in-flight If and descendants before commit", async t => {
  const { temporary, base, g, catalog, implement, input, runs } = await fixture(t);
  const running = join(temporary, "if-started");
  const completedChild = join(temporary, "child-completed");
  const child = `
    const fs = require('node:fs');
    fs.writeFileSync(process.argv[1], 'started');
    setTimeout(() => fs.writeFileSync(process.argv[2], 'completed'), 1500);
  `;
  implement.ifChecks = [check("slow-check", {
    ...command(`
      const [child, running, completed] = process.argv.slice(1);
      require('node:child_process').spawn(process.execPath, ['-e', child, running, completed], { stdio: 'ignore' });
      setInterval(() => {}, 1000);
    `, child, running, completedChild),
    timeoutSeconds: 30,
  })];
  let turns = 0;
  const agent = nativeAgent(async (_prompt, cwd) => {
    assert.equal(++turns, 1, "A cancelled check retried the agent");
    await writeFile(join(cwd, "result.txt"), "pending");
    return "Ready";
  });
  const started = await runs.start(input, catalog, agent.context);
  const deadline = Date.now() + 5000;
  for (;;) {
    const observed = await readFile(running, "utf8").catch(() => "");
    if (observed === "started") break;
    if (Date.now() >= deadline) assert.fail("If command did not start");
    await pause(15);
  }
  assert.equal(runs.stop(started.id).phase, "stopping");
  while (Date.now() < deadline + 5000) {
    const { selected } = await runs.read(started.id);
    if (selected?.finishedAt) {
      assert.equal(selected.phase, "cancelled", selected.messages.join("\n"));
      assert.equal(await g("rev-parse", "HEAD"), base);
      assert.equal(agent.archived(), 1);
      assert.equal(agent.subscribed(), false);
      await pause(1600);
      await assert.rejects(readFile(completedChild), { code: "ENOENT" });
      return;
    }
    await pause(15);
  }
  assert.fail("Stopping the run did not abort the If command");
});

test("Execute step runs a draft If in a temporary worktree and leaves the selected checkout alone", async t => {
  const { temporary, repo, base, g, catalog, workflow, runs } = await fixture(t);
  const worktrees = await g("worktree", "list", "--porcelain");
  const selected = join(repo, "package");
  await writeFile(join(selected, "tracked.txt"), "local changes");
  const cwdFile = join(temporary, "command-location");
  const trace = join(temporary, "hooks");
  const append = "require('node:fs').appendFileSync(process.argv[1], process.argv[2])";
  catalog.hooks.push(
    { id: "prepare", name: "Prepare", enabled: true,
      command: command(`${append}; require('node:fs').writeFileSync('scratch.txt', 'hook result')`, trace, "prepare\n") },
    { id: "clean", name: "Clean", enabled: true,
      command: command(`${append}; require('node:fs').unlinkSync('scratch.txt')`, trace, "clean\n") },
  );
  const draft = check("draft-lint", command(`
    const fs = require('node:fs');
    fs.writeFileSync(process.argv[1], process.cwd());
    if (fs.readFileSync('tracked.txt', 'utf8') !== 'from HEAD') throw new Error('Expected committed input');
    if (fs.readFileSync('scratch.txt', 'utf8') !== 'hook result') throw new Error('Expected setup hook');
    console.error('Draft If diagnostic');
    process.exit(1);
  `, cwdFile), { before: ["prepare"], after: ["clean"], allowFailure: true });
  const agent = nativeAgent(async () => assert.fail("Execute step launched the Implementer"));
  const result = await runs.executeStep({
    workflowId: workflow.id, check: draft, target: { kind: "directory", path: selected },
  }, catalog, agent.context);
  assert.equal(result.passed, false);
  assert.match(result.output, /Draft If diagnostic/);
  assert.equal(agent.created(), 0);
  const executed = await readFile(cwdFile, "utf8");
  assert.notEqual(executed, await realpath(selected));
  assert.notEqual(dirname(executed), await realpath(repo));
  assert.equal(await g("worktree", "list", "--porcelain"), worktrees);
  assert.equal(await g("rev-parse", "HEAD"), base);
  assert.equal(await readFile(join(selected, "tracked.txt"), "utf8"), "local changes");
  assert.equal(await readFile(trace, "utf8"), "prepare\nclean\n");
  await assert.rejects(readFile(join(selected, "scratch.txt")), { code: "ENOENT" });
  await assert.rejects(readFile(join(executed, "tracked.txt")), { code: "ENOENT" });
  assert.deepEqual((await runs.read()).runs, []);
});

test("Execute step rejects a selected directory that resolves outside the committed worktree", async t => {
  const { temporary, repo, g, catalog, workflow, runs } = await fixture(t);
  const outside = join(temporary, "outside");
  const selected = join(repo, "package", "linked");
  await mkdir(outside);
  try {
    await symlink(outside, selected, "dir");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (process.platform !== "win32" || !["EPERM", "EACCES", "ENOSYS"].includes(code ?? "")) throw error;
    t.skip("Creating directory symlinks is unavailable");
    return;
  }
  await g("config", "core.symlinks", "true");
  await g("add", "package/linked");
  assert.match(await g("ls-files", "--stage", "--", "package/linked"), /^120000 /);
  await g("commit", "-m", "Record directory symlink");
  const worktrees = await g("worktree", "list", "--porcelain");
  await unlink(selected);
  await mkdir(selected);

  const checkTrace = join(temporary, "command-ran");
  const draft = check("draft-lint", command("require('node:fs').writeFileSync(process.argv[1], 'ran')", checkTrace));
  const agent = nativeAgent(async () => assert.fail("Execute step launched the Implementer"));
  await assert.rejects(runs.executeStep({
    workflowId: workflow.id, check: draft, target: { kind: "directory", path: selected },
  }, catalog, agent.context), /outside the temporary Git checkout/);
  await assert.rejects(readFile(checkTrace), { code: "ENOENT" });
  assert.equal(agent.created(), 0);
  assert.equal(await g("worktree", "list", "--porcelain"), worktrees);
});
