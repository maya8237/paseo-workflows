import { randomUUID } from "node:crypto";
import { mkdtemp, realpath, rmdir, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, isAbsolute, join, relative } from "node:path";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { stageLabel, workflowAgents, workflowAvailable, workflowChain, workflowLaunchIssue, workflowNodes, type Catalog } from "../shared/builder";
import { isActiveRun, isPausedRun, type DeliveryOptions, type RunEvent, type RunFeed, type RunInput, type Status } from "../shared/workflow";
import { runDefault } from "./isolated-runner";
import { stepsFor } from "./steps";
import { runDelivery, validateDelivery, type PushedCommit } from "./delivery";
import { git, repositoryRoot } from "./git";
import { runWorkflowAgent } from "./agents";
import { createRunHistory, retainedRuns } from "./run-history";

type Paseo = PluginHandlerContext["paseo"];

async function resolveTarget(input: RunInput["target"], paseo: Paseo) {
  let projectId: string | undefined;
  let directory: string;
  let label: string;
  let workspace: ReturnType<Paseo["workspaces"]["ref"]> | undefined;
  if (input.kind === "directory") {
    if (!isAbsolute(input.path)) throw new Error("Enter an absolute directory path on the Paseo host.");
    directory = input.path;
    label = basename(input.path) || input.path;
  } else if (input.kind === "project") {
    const { projects } = await paseo.projects.list();
    const project = projects.find(entry => entry.projectId === input.projectId);
    if (!project) throw new Error("This Paseo project is unavailable.");
    projectId = project.projectId;
    directory = project.projectRootPath;
    label = project.projectDisplayName;
  } else {
    workspace = paseo.workspaces.ref(input.workspaceId);
    const snapshot = await workspace.refresh();
    if (!snapshot || !workspace.directory) throw new Error("This Paseo workspace is unavailable.");
    projectId = workspace.projectId ?? undefined;
    directory = workspace.directory;
    label = workspace.name ?? basename(directory);
  }
  try {
    directory = await realpath(directory);
    if (!(await stat(directory)).isDirectory()) throw new Error();
  } catch {
    throw new Error("The selected directory does not exist or cannot be opened on the Paseo host.");
  }
  return { target: { kind: input.kind, label, directory }, projectId, workspace };
}

export function createWorkflowRuns(history = createRunHistory()) {
  const runs = new Map<string, Status>();
  const controllers = new Map<string, AbortController>();
  const tasks = new Set<Promise<void>>();
  const checkouts = new Set<string>();
  const ready = history.load().then(entries => {
    for (const entry of entries.slice(-retainedRuns)) runs.set(entry.id, entry);
  });
  let disposed = false;

  function stop(runId: string) {
    const run = runs.get(runId);
    if (!run) throw new Error("This workflow run is unavailable.");
    if (isActiveRun(run) && run.phase !== "stopping") {
      run.phase = "stopping";
      controllers.get(runId)?.abort();
    }
    return run;
  }

  async function start(input: RunInput, catalog: Catalog, { paseo }: PluginHandlerContext) {
    await ready;
    const workflow = catalog.workflows.find(entry => entry.id === input.workflowId);
    if (!workflow?.enabled) throw new Error("Choose an enabled workflow from the library.");
    const { target: destination, projectId, workspace } = await resolveTarget(input.target, paseo);
    if (!workflowAvailable(workflow, projectId)) throw new Error("This workflow is available only in its Paseo project.");
    const chain = workflowChain(catalog, workflow);
    const issue = chain.issue ?? workflowLaunchIssue(chain.workflows);
    if (issue) throw new Error(issue);
    const overrides = new Map((input.agentOverrides ?? []).map(config => [config.id, config]));
    if (overrides.size !== (input.agentOverrides?.length ?? 0)) throw new Error("Each agent can have one run override.");
    const usedAgents = workflowAgents(catalog, chain.workflows);
    for (const config of overrides.values()) {
      if (!usedAgents.some(agent => agent.id === config.id)) throw new Error("An override refers to an agent outside this run.");
      if (config.skills.some(id => !catalog.skills.some(skill => skill.id === id))) {
        throw new Error("An agent override references a missing skill.");
      }
    }
    const runCatalog = { ...catalog, agents: catalog.agents.map(agent => ({ ...agent, ...overrides.get(agent.id) })) };
    const needsTask = chain.workflows.some(item => item.kind === "default");
    if (needsTask && !input.objective) throw new Error("Enter a task for the Default workflow.");
    const title = needsTask ? input.objective.split("\n")[0].trim().slice(0, 250) : workflow.name;
    const finalPush = chain.workflows.findLastIndex(item => workflowNodes(item).enabled("push"));
    const execution = chain.workflows.map((item, index) => {
      const { get, enabled: on } = workflowNodes(item);
      const call = on("call") ? get("call") : undefined;
      const target = call && catalog.workflows.find(candidate => candidate.id === call.targetWorkflowId);
      const publishFromCurrent = item.kind === "default" && input.checkoutMode === "current" && on("commit") && index <= finalPush;
      const options: DeliveryOptions = {
        remote: input.remote, jobs: input.jobs, waitMinutes: input.waitMinutes,
        title: input.title || title, commitMessage: title.slice(0, 100),
        commit: on("commit"), push: on("push"), mergeRequest: on("mergeRequest"),
        updateDescription: item.updateDescription,
        branchFromDefault: on("branch") || publishFromCurrent,
        watch: on("watch"),
        repair: item.kind !== "default" && on("fix"), review: on("review"),
        maxFixes: item.rounds,
      };
      const delivery = options.commit || options.push || options.mergeRequest || options.watch;
      if (delivery || (item.kind !== "default" && !call)) validateDelivery(options);
      if (call && !target) throw new Error(`Choose a workflow for ${item.name} → Call workflow.`);
      return { workflow: item, target, options, delivery };
    });
    const controller = new AbortController();
    const { signal } = controller;
    const gitRoot = await repositoryRoot(destination.directory, signal);
    const root = gitRoot ? await realpath(gitRoot) : destination.directory;
    if (!gitRoot && execution.some(item => item.delivery || item.workflow.kind !== "default")) {
      throw new Error("Git delivery and CI workflows require a Git checkout. Choose a Git directory or turn off delivery steps.");
    }
    if (disposed) throw new Error("Paseo Workflows is reloading.");
    if (checkouts.has(root)) throw new Error("A workflow is already active in this checkout.");
    checkouts.add(root);
    const id = randomUUID();
    const mode = gitRoot ? input.checkoutMode : "current";
    const run: Status = {
      id, phase: "running", workflowId: workflow.id, workflowName: workflow.name, messages: [], agents: [], events: [], jobs: [],
      target: destination, startedAt: Date.now(), title: input.title || title, checkoutMode: mode,
    };
    runs.set(id, run);
    controllers.set(id, controller);
    const prune = () => {
      for (const [runId, entry] of runs) {
        if (runs.size <= retainedRuns) break;
        if (!isActiveRun(entry)) runs.delete(runId);
      }
    };
    const log = (message: string) => {
      run.messages = [...run.messages.slice(-99), message.slice(0, 3500)];
    };
    const event = (kind: RunEvent["kind"], title: string, workflow?: string) => {
      run.events = [...run.events.slice(-79), { kind, title: title.slice(0, 600), at: Date.now(), workflow }];
    };

    const task = (async () => {
      prune();
      await history.save(runs.values());
      let isolatedCheckout: string | undefined;
      try {
        signal.throwIfAborted();
        let cwd = destination.directory;
        if (mode === "worktree") {
          const parent = await mkdtemp(join(tmpdir(), "paseo-workflow-"));
          const checkout = join(parent, "checkout");
          const branch = `paseo/${workflow.kind}-${randomUUID().slice(0, 12)}`;
          try {
            await git(root, signal, "worktree", "add", "-b", branch, checkout, "HEAD");
          } catch (error) {
            await rmdir(parent).catch(() => {});
            throw error;
          }
          isolatedCheckout = await realpath(checkout);
          checkouts.add(isolatedCheckout);
          cwd = join(isolatedCheckout, relative(root, destination.directory));
          if (!(await stat(cwd).catch(() => null))?.isDirectory()) {
            throw new Error("The selected subdirectory is absent from the isolated Git checkout.");
          }
          log(`Created ${branch} in ${isolatedCheckout}.`);
          event("milestone", "Created worktree");
        } else if (!gitRoot) {
          log("Working in the selected directory in place.");
          event("milestone", "Started in the selected directory");
        } else {
          if (workflow.kind === "default" && await git(root, signal, "status", "--porcelain=v1", "--untracked-files=normal")) {
            throw new Error("Commit or stash changes before starting Default in the current checkout.");
          }
          log("Working in the current checkout.");
          event("milestone", "Started in the current checkout");
        }
        run.checkout = cwd;
        let agentWorkspace: Promise<ReturnType<Paseo["workspaces"]["ref"]>> | undefined;
        const workspaceForAgent = () => {
          agentWorkspace ??= workspace?.directory === cwd ? Promise.resolve(workspace) : paseo.workspaces.create({
            source: { kind: "directory", path: cwd }, title: `Workflow · ${workflow.name}`, background: true,
          });
          return agentWorkspace;
        };
        let deliveryTree: string | undefined;
        let pushed: PushedCommit | undefined;
        const execute = async (index: number) => {
          signal.throwIfAborted();
          const { workflow: current, target, options, delivery } = execution[index];
          run.activeWorkflowId = current.id;
          delete run.step;
          const steps = stepsFor(cwd, current, runCatalog, signal, stage => {
            run.step = stageLabel(stage, current.kind);
            log(run.step);
            event("step", run.step, current.name);
            if (stage === "watch") run.jobs = [];
          }, log, async (config, prompt) => {
            const step = run.step ?? config.name;
            return runWorkflowAgent(await workspaceForAgent(), paseo.providers, config, prompt, `${current.name} · ${step}`, signal, (phase, agentId, detail) => {
              const existing = run.agents.find(entry => entry.id === agentId);
              const state = { phase, detail: detail?.slice(0, 600) };
              if (existing) Object.assign(existing, state);
              else run.agents.push({ id: agentId, workflowId: current.id, name: config.name, step, ...state });
              if (signal.aborted) return;
              if (phase === "stopped" || phase === "failed") {
                const next = phase === "stopped" ? "agent_stopped" : "agent_failed";
                if (run.phase !== next) event("milestone", `${config.name} ${phase}`, current.name);
                run.phase = next;
              } else if (isPausedRun(run)) {
                run.phase = "running";
                event("milestone", `${config.name} continued`, current.name);
              }
            }, log);
          });
          if (current.kind === "default") {
            deliveryTree = await runDefault(cwd, current, input.objective, {
              signal, log, agent: steps.defaultAgent, checks: steps.checks,
            }, Boolean(gitRoot));
          }
          if (delivery) {
            const result = await runDelivery(cwd, current.kind, options, {
              signal, log, urls(kind, url) { run[kind] = url; },
              updateJobs(jobs) { run.jobs = jobs.slice(0, 200); },
              agent: steps.agent, before: steps.before, after: steps.after, deliveryTree,
              pushed: index > 0 && current.kind !== "default" ? pushed : undefined,
            });
            deliveryTree = result.deliveryTree;
            pushed = result.pushed ?? pushed;
          }
          if (target?.enabled) {
            await steps.before("call");
            if (target.kind !== "default" && !pushed) throw new Error(`Push must succeed before calling ${target.name}.`);
            log(`${current.name} → ${target.name}`);
            event("milestone", `Started ${target.name}`);
            await execute(index + 1);
            run.activeWorkflowId = current.id;
            run.step = stageLabel("call");
            await steps.after("call");
          } else if (target) {
            log(`Skipped ${target.name} because it is off.`);
          }
        };
        await execute(0);
        signal.throwIfAborted();
        delete run.step;
        run.phase = "succeeded";
        log("Workflow complete.");
        event("success", "Workflow complete");
      } catch (error) {
        run.phase = signal.aborted ? "cancelled" : "failed";
        const reason = signal.aborted ? "Workflow cancelled." : error instanceof Error ? error.message : String(error);
        log(reason);
        event(run.phase === "failed" ? "error" : "cancelled", reason);
      } finally {
        run.finishedAt = Date.now();
        controllers.delete(id);
        checkouts.delete(root);
        if (isolatedCheckout) checkouts.delete(isolatedCheckout);
        prune();
        await history.save(runs.values());
      }
    })();
    tasks.add(task);
    void task.then(() => tasks.delete(task), () => tasks.delete(task));
    return run;
  }

  return {
    async read(runId?: string): Promise<RunFeed> {
      await ready;
      const newest = [...runs.values()].reverse();
      return {
        runs: newest.map(({ id, phase, workflowId, workflowName, title, target, startedAt, finishedAt, step }) =>
          ({ id, phase, workflowId, workflowName, title, target, startedAt, finishedAt, step })),
        selected: (runId ? runs.get(runId) : undefined) ?? newest.find(isActiveRun) ?? newest[0] ?? null,
      };
    },
    start,
    stop,
    async dispose() {
      disposed = true;
      for (const controller of controllers.values()) controller.abort();
      await Promise.allSettled(tasks);
    },
  };
}
