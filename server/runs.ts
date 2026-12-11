import { randomUUID } from "node:crypto";
import { mkdtemp, realpath, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { stageLabel, workflowAgents, workflowChain, workflowNodes, type Catalog } from "../shared/builder";
import type { DeliveryOptions, RunInput, Status } from "../shared/workflow";
import { runDefault } from "./isolated-runner";
import { stepsFor } from "./steps";
import { runDelivery, validateDelivery } from "./delivery";
import { git } from "./git";
import { runWorkflowAgent, WorkflowAgentStopped } from "./agents";

type Run = { controller: AbortController; status: Status };

export function createWorkflowRuns() {
  const runs = new Map<string, Run>();
  const checkouts = new Set<string>();
  const retainedRuns = 100;
  const idle: Status = { phase: "idle", messages: [] };

  function stop(workspaceId: string) {
    const run = runs.get(workspaceId);
    if (!run) return idle;
    if (run.status.phase === "running") {
      run.status.phase = "stopping";
      run.controller.abort();
    }
    return run.status;
  }

  function start(input: RunInput, catalog: Catalog, { paseo }: PluginHandlerContext) {
    const workflow = catalog.workflows.find(entry => entry.id === input.workflowId);
    if (!workflow?.enabled) throw new Error("Choose an enabled workflow from the library.");
    const chain = workflowChain(catalog, workflow);
    if (chain.issue) throw new Error(chain.issue);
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
    const title = input.title || (needsTask ? input.objective.split("\n")[0].slice(0, 250) : "");
    const execution = chain.workflows.map(item => {
      const { get, enabled: on } = workflowNodes(item);
      const call = on("call") ? get("call") : undefined;
      const target = call && catalog.workflows.find(candidate => candidate.id === call.targetWorkflowId);
      const options: DeliveryOptions = {
        remote: input.remote, jobs: input.jobs, waitMinutes: input.waitMinutes, title,
        commit: on("commit"), push: on("push"), mergeRequest: on("mergeRequest"),
        branchFromDefault: on("branch"), watch: on("watch"),
        repair: item.kind !== "default" && on("fix"), review: on("review"),
        maxFixes: item.rounds,
      };
      const delivery = options.commit || options.push || options.mergeRequest || options.watch;
      if (delivery || (item.kind !== "default" && !call)) validateDelivery(options);
      if (call && !target) throw new Error(`Choose a workflow for ${item.name} → Call workflow.`);
      return { workflow: item, target, options, delivery };
    });
    const id = input.workspaceId;
    const previous = runs.get(id)?.status.phase;
    if (previous === "running" || previous === "stopping") {
      throw new Error("A workflow is already active in this workspace.");
    }
    const run: Run = { controller: new AbortController(), status: { phase: "running", workflowId: workflow.id, messages: [], agents: [] } };
    runs.delete(id);
    runs.set(id, run);
    const { signal } = run.controller;
    const log = (message: string) => {
      run.status.messages = [...run.status.messages.slice(-99), message.slice(0, 3500)];
    };

    void (async () => {
      const locked: string[] = [];
      const lock = (cwd: string) => {
        if (checkouts.has(cwd)) throw new Error("A workflow is already active in this checkout.");
        checkouts.add(cwd);
        locked.push(cwd);
      };
      try {
        const workspace = paseo.workspaces.ref(id);
        const snapshot = await workspace.refresh();
        if (!snapshot || !workspace.directory) throw new Error("This Paseo workspace is unavailable.");
        const root = await realpath(await git(workspace.directory, signal, "rev-parse", "--show-toplevel"));
        lock(root);
        let cwd = root;
        let agentWorkspace = workspace;
        if (workflow.kind === "default") {
          if (await git(root, signal, "status", "--porcelain=v1", "--untracked-files=normal")) {
            throw new Error("Commit or stash changes before starting an isolated Default workflow.");
          }
          const parent = await mkdtemp(join(tmpdir(), "paseo-workflow-"));
          cwd = join(parent, "checkout");
          const branch = `paseo/default-${randomUUID().slice(0, 12)}`;
          try {
            await git(root, signal, "worktree", "add", "-b", branch, cwd, "HEAD");
          } catch (error) {
            await rmdir(parent).catch(() => {});
            throw error;
          }
          cwd = await realpath(cwd);
          lock(cwd);
          run.status.checkout = cwd;
          log(`Created ${branch} in ${cwd}.`);
          agentWorkspace = await paseo.workspaces.create({
            source: { kind: "directory", path: cwd }, title: `Workflow · ${workflow.name}`,
          });
        }
        if (workflow.kind !== "default" && workspace.directory !== cwd) {
          agentWorkspace = await paseo.workspaces.create({
            source: { kind: "directory", path: cwd }, title: `Workflow · ${workflow.name}`,
          });
        }
        let deliveryTree: string | undefined;
        const execute = async (index: number) => {
          signal.throwIfAborted();
          const { workflow: current, target, options, delivery } = execution[index];
          run.status.activeWorkflowId = current.id;
          delete run.status.step;
          const steps = stepsFor(cwd, current, runCatalog, signal, stage => {
            run.status.step = stageLabel(stage, current.kind);
            log(run.status.step);
          }, log, (config, prompt) => {
            const step = run.status.step ?? config.name;
            return runWorkflowAgent(agentWorkspace, paseo.providers, config, prompt, `${current.name} · ${step}`, signal, (phase, agentId) => {
              const agents = run.status.agents ?? [];
              const existing = agents.find(entry => entry.id === agentId);
              if (existing) existing.phase = phase;
              else run.status.agents = [...agents, { id: agentId, workflowId: current.id, name: config.name, step, phase }];
            }, log);
          });
          if (current.kind === "default") {
            deliveryTree = await runDefault(cwd, current, input.objective, {
              signal, log, agent: steps.defaultAgent, checks: steps.checks,
            });
          }
          if (delivery) {
            deliveryTree = await runDelivery(cwd, current.kind, options, {
              signal, log, urls(kind, url) { run.status[kind] = url; },
              agent: steps.agent, before: steps.before, after: steps.after, deliveryTree,
            });
          }
          if (target?.enabled) {
            await steps.before("call");
            log(`${current.name} → ${target.name}`);
            await execute(index + 1);
            run.status.activeWorkflowId = current.id;
            run.status.step = stageLabel("call");
            await steps.after("call");
          } else if (target) {
            log(`Skipped ${target.name} because it is off.`);
          }
        };
        await execute(0);
        signal.throwIfAborted();
        delete run.status.step;
        run.status.phase = "succeeded";
        log("Workflow complete.");
      } catch (error) {
        run.status.phase = signal.aborted || error instanceof WorkflowAgentStopped ? "cancelled" : "failed";
        log(signal.aborted ? "Workflow cancelled." : error instanceof Error ? error.message : String(error));
      } finally {
        for (const cwd of locked) checkouts.delete(cwd);
        for (const [workspaceId, entry] of runs) {
          if (runs.size <= retainedRuns) break;
          if (entry.status.phase !== "running" && entry.status.phase !== "stopping") runs.delete(workspaceId);
        }
      }
    })();
    return run.status;
  }

  return {
    read: (workspaceId: string) => runs.get(workspaceId)?.status ?? idle,
    start,
    stop,
    dispose() {
      for (const run of runs.values()) run.controller.abort();
    },
  };
}
