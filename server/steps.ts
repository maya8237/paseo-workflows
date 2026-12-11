import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { stageLabel, workflowNodes, type Agent, type Catalog, type Command, type Stage, type Workflow } from "../shared/builder";
import { withoutForgeTokens } from "./forge";

const exec = promisify(execFile);

export function stepsFor(
  cwd: string,
  workflow: Workflow,
  catalog: Catalog,
  signal: AbortSignal,
  progress: (stage: Stage) => void,
  log: (message: string) => void,
  runAgent: (agent: Agent, prompt: string) => Promise<string>,
) {
  const { get: node } = workflowNodes(workflow);
  const agents = new Map(catalog.agents.map(agent => [agent.id, {
    agent,
    instructions: [agent.instructions, ...agent.skills.map(id => {
      const skill = catalog.skills.find(entry => entry.id === id)!;
      return `Skill: ${skill.name}\n${skill.instructions}`;
    })].filter(Boolean).join("\n\n"),
  }]));
  const hooksById = new Map(catalog.hooks.filter(hook => hook.enabled).map(hook => [hook.id, hook]));

  const command = async (item: Command) => {
    signal.throwIfAborted();
    try {
      await exec(item.executable, item.args, {
        cwd, signal, timeout: item.timeoutSeconds * 1000, maxBuffer: 1024 * 1024,
        env: { ...process.env, ...withoutForgeTokens, GIT_TERMINAL_PROMPT: "0" },
      });
      return "";
    } catch (problem) {
      signal.throwIfAborted();
      const error = problem as { code?: unknown; stdout?: string; stderr?: string };
      if (typeof error.code !== "number") {
        throw new Error(`Could not run ${item.executable} within its time or output limit.`);
      }
      return `${item.executable} exited with status ${error.code}.\n${(error.stdout ?? "").slice(-3000)}\n${(error.stderr ?? "").slice(-3000)}`;
    }
  };

  const hooks = async (stage: Stage, position: "before" | "after") => {
    signal.throwIfAborted();
    if (position === "before") progress(stage);
    for (const id of node(stage)?.[position] ?? []) {
      const hook = hooksById.get(id);
      if (!hook) continue;
      log(`${stageLabel(stage, workflow.kind)} · ${position} hook · ${hook.name}`);
      if (await command(hook.command)) {
        throw new Error(`Hook "${hook.name}" failed ${position} ${stageLabel(stage, workflow.kind)}.`);
      }
    }
  };

  const agent = (stage: Stage, prompt: string) => {
    const id = node(stage)?.agentId;
    const config = id ? agents.get(id) : undefined;
    if (!config) throw new Error(`Choose an agent for ${stageLabel(stage, workflow.kind)}.`);
    return runAgent(config.agent, [prompt, config.instructions].filter(Boolean).join("\n\n"));
  };

  return {
    before: (stage: Stage) => hooks(stage, "before"),
    after: (stage: Stage) => hooks(stage, "after"),
    agent,
    async defaultAgent(stage: Stage, prompt: string) {
      await hooks(stage, "before");
      const result = await agent(stage, prompt);
      await hooks(stage, "after");
      return result;
    },
    async checks(stage: "check" | "final") {
      await hooks(stage, "before");
      const own = node(stage)?.commands ?? [];
      const checks = stage === "final" && !own.length && node("check")?.enabled ? node("check")?.commands ?? [] : own;
      if (!checks.length) log(`${stageLabel(stage, workflow.kind)} · no commands configured.`);
      const failures: string[] = [];
      for (const item of checks) {
        log(`${stageLabel(stage, workflow.kind)} · ${item.executable}`);
        const failure = await command(item);
        if (failure) failures.push(failure);
      }
      await hooks(stage, "after");
      return failures;
    },
  };
}
