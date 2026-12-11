import { setTimeout as sleep } from "node:timers/promises";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { Agent } from "../shared/builder";
import type { RunAgent } from "../shared/workflow";

type Workspace = ReturnType<PluginHandlerContext["paseo"]["workspaces"]["ref"]>;
type Providers = PluginHandlerContext["paseo"]["providers"];

export class WorkflowAgentStopped extends Error {}

export async function runWorkflowAgent(
  workspace: Workspace, providers: Providers, config: Agent, prompt: string, title: string, signal: AbortSignal,
  update: (phase: RunAgent["phase"], id: string) => void,
  log: (message: string) => void,
) {
  signal.throwIfAborted();
  let provider = config.provider;
  if (!provider.includes("/")) {
    const { models, error } = await providers.listModels(provider, { cwd: workspace.directory ?? undefined });
    const selectable = models?.filter(model => model.isSelectable !== false) ?? [];
    const model = selectable.find(item => item.isDefault) ?? selectable[0];
    if (!model) throw new Error(error || `Choose a model for ${config.name}. ${provider} has no available models.`);
    provider = model.id.startsWith(`${provider}/`) ? model.id : `${provider}/${model.id}`;
  }
  signal.throwIfAborted();
  const agent = await workspace.agents.create({
    title, config: { provider, ...(config.mode ? { modeId: config.mode } : {}) },
    env: { GITLAB_TOKEN: "", GITHUB_TOKEN: "", GH_TOKEN: "" }, background: false,
  });
  let interrupted = false;
  let settled = false;
  let unsubscribe: (() => void) | undefined;
  let archive: Promise<unknown> | undefined;
  const close = () => {
    archive ??= agent.archive().catch(() => log(`Could not close agent ${agent.id}.`));
    return archive;
  };
  let abort = () => {};
  const aborted = new Promise<never>((_, reject) => {
    abort = () => {
      void close();
      reject(signal.reason);
    };
  });
  signal.addEventListener("abort", abort, { once: true });
  const checkInterrupted = () => {
    signal.throwIfAborted();
    if (interrupted) throw new WorkflowAgentStopped(`Stopped ${config.name} from its Paseo chat.`);
  };

  try {
    signal.throwIfAborted();
    const timeline = agent.timeline.subscribe(({ event }) => {
      if (event.type === "turn_canceled") interrupted = true;
    });
    unsubscribe = timeline;
    await Promise.race([timeline.ready, aborted]);
    update("running", agent.id);
    if (config.includeProviderSkills) {
      const catalog = await Promise.race([agent.commands().catch(() => null), aborted]);
      const skills = (catalog?.commands ?? [])
        .filter(command => command.kind === "skill")
        .map(({ name, description }) => ({ name, description: description.slice(0, 350) }));
      const guidance = "Use the provider’s native skill mechanism to load any skills relevant to this task.";
      if (!catalog || catalog.error) {
        log(`${config.name}: could not list provider skills. The agent can still use skills it discovers.`);
      } else {
        log(`${config.name}: discovered ${skills.length} provider skills.`);
      }
      const listing = skills.length
        ? `\nProvider skill catalog (names and descriptions): ${JSON.stringify(skills)}`
        : "";
      prompt += `\n\n${guidance}${listing}`;
    }
    const timeout = Date.now() + 600_000;
    let result = await Promise.race([agent.run(prompt, { timeoutMs: 600_000 }), aborted]);
    while (result.status === "permission") {
      update("permission", agent.id);
      log(`${config.name} is waiting for approval in its Paseo chat.`);
      while (Date.now() < timeout) {
        checkInterrupted();
        const snapshot = await Promise.race([agent.refresh(), aborted]);
        if (!snapshot) throw new Error(`Agent "${config.name}" is unavailable.`);
        if (!snapshot.agent.pendingPermissions.length) break;
        await sleep(500, undefined, { signal });
      }
      checkInterrupted();
      const remaining = timeout - Date.now();
      if (remaining <= 0) throw new Error(`Agent "${config.name}" timed out waiting for approval.`);
      update("running", agent.id);
      result = await Promise.race([agent.waitForFinish(remaining), aborted]);
    }
    settled = result.status === "idle" || result.status === "error";
    checkInterrupted();
    if (result.status !== "idle" || !result.lastMessage?.trim()) {
      throw new Error(`Agent "${config.name}" ended with status ${result.status} or returned an empty response.`);
    }
    if (result.final?.backgroundWork?.count) {
      settled = false;
      const work = await Promise.race([agent.backgroundWork.list(), aborted]);
      await Promise.race([Promise.all(work.map(item => agent.backgroundWork.stop(item))), aborted]);
      settled = true;
      checkInterrupted();
    }
    update("finished", agent.id);
    return result.lastMessage;
  } catch (error) {
    update(signal.aborted || interrupted ? "stopped" : "failed", agent.id);
    throw error;
  } finally {
    signal.removeEventListener("abort", abort);
    unsubscribe?.();
    if (!settled && !interrupted) void close();
    if (archive) await archive;
  }
}
