import { setTimeout as sleep } from "node:timers/promises";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { Agent } from "../shared/builder";
import type { RunAgent } from "../shared/workflow";

type Workspace = ReturnType<PluginHandlerContext["paseo"]["workspaces"]["ref"]>;
type Providers = PluginHandlerContext["paseo"]["providers"];

const turnTimeout = 600_000;

function withSignal<T>(work: Promise<T>, signal: AbortSignal) {
  return new Promise<T>((resolve, reject) => {
    const abort = () => {
      signal.removeEventListener("abort", abort);
      reject(signal.reason);
    };
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    void work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

export async function runWorkflowAgent(
  workspace: Workspace, providers: Providers, config: Agent, prompt: string, title: string, signal: AbortSignal,
  update: (phase: RunAgent["phase"], id: string, detail?: string) => void,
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
  const readOnlyCodex = provider.startsWith("codex/") && config.mode === "read-only";
  const agent = await workspace.agents.create({
    title,
    config: {
      provider,
      ...(readOnlyCodex
        ? { modeId: "auto", options: { sandbox_mode: "read-only" } }
        : config.mode ? { modeId: config.mode } : {}),
    },
    env: { GITLAB_TOKEN: "", GITHUB_TOKEN: "", GH_TOKEN: "" }, background: false,
  });
  let settled = false;
  let turn = 0;
  let pausedTurn = -1;
  let resume: (() => void) | undefined;
  let unsubscribe: (() => void) | undefined;
  let archive: Promise<unknown> | undefined;
  const observation = new AbortController();
  const lifetime = AbortSignal.any([signal, observation.signal]);
  const wait = <T>(work: Promise<T>) => withSignal(work, lifetime);
  const close = () => {
    archive ??= agent.archive().catch(() => log(`Could not close agent ${agent.id}.`));
    return archive;
  };
  const pause = (phase: "stopped" | "failed", detail?: string) => {
    if (lifetime.aborted) return;
    pausedTurn = turn;
    settled = true;
    update(phase, agent.id, detail);
    log(`${config.name} ${phase}. Waiting for a new message in its Paseo chat.`);
  };

  try {
    signal.throwIfAborted();
    update("running", agent.id);
    const timeline = agent.timeline.subscribe(({ event }) => {
      if (event.type === "turn_started") {
        turn++;
        if (pausedTurn >= 0) update("running", agent.id);
        resume?.();
      } else if (event.type === "turn_canceled") {
        pause("stopped");
      } else if (event.type === "turn_failed") {
        pause("failed", event.error);
      } else if (event.type === "error") {
        observation.abort(new Error(`Could not follow ${config.name}'s Paseo chat. ${event.error}`));
      }
    });
    unsubscribe = timeline;
    await wait(timeline.ready);
    if (config.includeProviderSkills) {
      const catalog = await wait(agent.commands().catch(() => null));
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
    let sendPrompt = true;
    for (;;) {
      while (turn <= pausedTurn) {
        await wait(new Promise<void>(resolve => { resume = resolve; }));
      }
      resume = undefined;
      pausedTurn = -1;
      lifetime.throwIfAborted();
      update("running", agent.id);
      settled = false;
      const deadline = Date.now() + turnTimeout;
      const starting = sendPrompt;
      sendPrompt = false;
      try {
        let result = await wait(starting ? agent.run(prompt, { timeoutMs: turnTimeout }) : agent.waitForFinish(turnTimeout));
        while (result.status === "permission" && pausedTurn < 0) {
          update("permission", agent.id);
          log(`${config.name} is waiting for approval in its Paseo chat.`);
          while (pausedTurn < 0 && Date.now() < deadline) {
            const snapshot = await wait(agent.refresh());
            if (!snapshot) throw new Error("This agent is unavailable.");
            if (!snapshot.agent.pendingPermissions.length) break;
            await sleep(500, undefined, { signal: lifetime });
          }
          if (pausedTurn >= 0) break;
          const remaining = deadline - Date.now();
          if (remaining <= 0) throw new Error("Timed out waiting for approval.");
          update("running", agent.id);
          result = await wait(agent.waitForFinish(remaining));
        }
        if (pausedTurn >= 0) continue;
        if (result.final?.archivedAt) throw new Error("This agent has been archived.");
        if (result.status !== "idle" || !result.lastMessage?.trim()) {
          throw new Error(result.error || (result.status === "timeout" ? "This turn timed out." : "The agent returned no response."));
        }
        if (result.final?.backgroundWork?.count) {
          const work = await wait(agent.backgroundWork.list());
          await wait(Promise.all(work.map(item => agent.backgroundWork.stop(item))));
        }
        if (pausedTurn >= 0) continue;
        lifetime.throwIfAborted();
        settled = true;
        update("finished", agent.id);
        return result.lastMessage;
      } catch (error) {
        lifetime.throwIfAborted();
        if (pausedTurn < 0) pause("failed", error instanceof Error ? error.message : String(error));
      }
    }
  } catch (error) {
    update(signal.aborted ? "stopped" : "failed", agent.id, signal.aborted ? undefined : String(error));
    throw error;
  } finally {
    unsubscribe?.();
    if (!settled || signal.aborted) void close();
    if (archive) await archive;
  }
}
