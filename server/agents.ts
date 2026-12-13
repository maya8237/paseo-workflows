import { setTimeout as sleep } from "node:timers/promises";
import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import type { Agent } from "../shared/builder";
import { workflowRunAgentLabel } from "../shared/catalog";
import type { RunAgent } from "../shared/workflow";
import { forgeTokenEnvironment } from "./forge";

type Workspace = ReturnType<PluginHandlerContext["paseo"]["workspaces"]["ref"]>;
type Providers = PluginHandlerContext["paseo"]["providers"];
type ProviderEntry = Awaited<ReturnType<Providers["snapshot"]>>["entries"][number];

export function resolveProvider(provider: string, entries: ProviderEntry[]) {
  if (provider !== "paseo-default") return provider;
  return entries.find(entry => entry.enabled && entry.status === "ready")?.provider
    ?? entries.find(entry => entry.enabled)?.provider;
}

export function selectDefaultModel(models: Awaited<ReturnType<Providers["listModels"]>>["models"] | undefined) {
  const selectable = models?.filter(model => model.isSelectable !== false) ?? [];
  return selectable.find(model => model.isDefault) ?? selectable[0];
}

type ProviderModel = NonNullable<Awaited<ReturnType<Providers["listModels"]>>["models"]>[number];
export function selectConfiguredModel(
  models: ProviderModel[] | undefined, provider: string, requestedId: string,
) {
  const selectable = models?.filter(model => model.isSelectable !== false) ?? [];
  if (requestedId) {
    const shortId = requestedId.startsWith(`${provider}/`) ? requestedId.slice(provider.length + 1) : requestedId;
    const selected = selectable.find(model => {
      const modelId = model.id.startsWith(`${provider}/`) ? model.id.slice(provider.length + 1) : model.id;
      return modelId === shortId || model.aliases?.includes(shortId);
    });
    if (selected) return selected;
  }
  return selectable.find(model => model.isDefault) ?? selectable[0];
}

export function selectProviderMode(provider: ProviderEntry | undefined, modeId: string, providerId = provider?.provider) {
  if (!modeId) return undefined;
  // Paseo's Claude mode set has no read-only mode. Honor the host's advertised
  // default rather than forcing a workflow-specific permission policy.
  if (providerId === "claude" && modeId === "read-only") {
    const defaultMode = provider?.defaultModeId;
    return defaultMode && provider.modes?.some(mode => mode.id === defaultMode) ? defaultMode : undefined;
  }
  if (provider && !provider.modes?.some(mode => mode.id === modeId)) return undefined;
  return modeId;
}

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
  afterTurn?: (message: string) => Promise<string | undefined>,
  attention?: (agentId: string, title: string) => void,
) {
  signal.throwIfAborted();
  let provider = config.provider;
  let selectedProvider: ProviderEntry | undefined;
  let snapshot: Awaited<ReturnType<Providers["snapshot"]>> | undefined;
  if (provider === "paseo-default") {
    snapshot = await providers.waitForReady({ cwd: workspace.directory ?? undefined, timeoutMs: 12_000 });
    provider = resolveProvider(provider, snapshot.entries) ?? "";
    selectedProvider = snapshot.entries.find(entry => entry.provider === provider);
    if (!provider) throw new Error("No enabled Paseo provider is available for this agent.");
  }
  const slash = provider.indexOf("/");
  const providerId = slash < 0 ? provider : provider.slice(0, slash);
  // Built-in Claude's mode IDs differ from the legacy Codex IDs. Resolve that
  // provider definition even for an explicit Claude/model selection.
  if (config.mode && providerId === "claude" && !snapshot) {
    snapshot = await providers.waitForReady({ cwd: workspace.directory ?? undefined, timeoutMs: 12_000 });
    selectedProvider = snapshot.entries.find(entry => entry.provider === providerId);
  }
  const requestedModel = slash < 0 ? "" : provider.slice(slash + 1);
  const { models, error } = await providers.listModels(providerId, { cwd: workspace.directory ?? undefined });
  const model = selectConfiguredModel(models, providerId, requestedModel);
  if (!model) {
    throw new Error(error || `Choose a model for ${config.name}. ${providerId} has no available models.`);
  }
  provider = model.id.startsWith(`${providerId}/`) ? model.id : `${providerId}/${model.id}`;
  signal.throwIfAborted();
  const readOnlyCodex = provider.startsWith("codex/") && config.mode === "read-only";
  const modeId = selectProviderMode(selectedProvider, config.mode, providerId);
  const agent = await workspace.agents.create({
    title,
    config: {
      provider,
      ...(readOnlyCodex
        ? { modeId: "auto", options: { sandbox_mode: "read-only" } }
        : modeId ? { modeId } : {}),
    },
    env: forgeTokenEnvironment(""), background: false,
    labels: { [workflowRunAgentLabel]: "true" },
  });
  let settled = false;
  let turn = 0;
  let pausedTurn = -1;
  let resume: (() => void) | undefined;
  let unsubscribe: (() => void) | undefined;
  let archive: Promise<unknown> | undefined;
  const notifiedPermissions = new Set<string>();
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
    const authError = phase === "failed" && provider.startsWith("codex/") && /401 Unauthorized|missing bearer/i.test(detail ?? "");
    update(phase, agent.id, authError ? "Codex authentication failed. Sign in to Codex on the Paseo host, then send a new message in this chat." : detail);
    log(`${config.name} ${phase}. Waiting for a new message in its Paseo chat.`);
  };
  const waitForTurn = async (request: Promise<Awaited<ReturnType<typeof agent.run>>>) => {
    let result = await wait(request);
    while (result.status === "timeout" && pausedTurn < 0) {
      const snapshot = await wait(agent.refresh());
      if (!snapshot) throw new Error("This agent is unavailable.");
      if (snapshot.agent.status === "error" || snapshot.agent.status === "closed") {
        throw new Error(snapshot.agent.lastError || "The agent stopped before finishing its turn.");
      }
      log(`${config.name} is still working. Waiting for its turn to finish.`);
      result = await wait(agent.waitForFinish(turnTimeout));
    }
    return result;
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
      } else if (event.type === "permission_requested") {
        const request = event.request;
        if (request.kind === "question" && !notifiedPermissions.has(request.id)) {
          notifiedPermissions.add(request.id);
          update("permission", agent.id, request.title || request.description || "The agent has a question for you.");
          log(`${config.name} asked a question in its Paseo chat.`);
          attention?.(agent.id, request.title || `${config.name} has a question`);
        }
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
    let nextPrompt: string | undefined = prompt;
    for (;;) {
      while (turn <= pausedTurn) {
        await wait(new Promise<void>(resolve => { resume = resolve; }));
      }
      resume = undefined;
      pausedTurn = -1;
      lifetime.throwIfAborted();
      update("running", agent.id);
      settled = false;
      const outgoing = nextPrompt;
      nextPrompt = undefined;
      let message: string;
      let completedTurn: number;
      try {
        let result = await waitForTurn(outgoing !== undefined
          ? agent.run(outgoing, { timeoutMs: turnTimeout })
          : agent.waitForFinish(turnTimeout));
        while (result.status === "permission" && pausedTurn < 0) {
          const pending = (await wait(agent.refresh()))?.agent.pendingPermissions ?? [];
          const question = pending.find(request => request.kind === "question");
          update("permission", agent.id, question?.title || question?.description || "The agent needs your response in its Paseo chat.");
          log(`${config.name} is waiting for ${question ? "an answer" : "approval"} in its Paseo chat.`);
          while (pausedTurn < 0) {
            const snapshot = await wait(agent.refresh());
            if (!snapshot) throw new Error("This agent is unavailable.");
            if (!snapshot.agent.pendingPermissions.length) break;
            await sleep(500, undefined, { signal: lifetime });
          }
          if (pausedTurn >= 0) break;
          update("running", agent.id);
          result = await waitForTurn(agent.waitForFinish(turnTimeout));
        }
        if (pausedTurn >= 0) continue;
        if (result.final?.archivedAt) throw new Error("This agent has been archived.");
        if (result.status !== "idle" || !result.lastMessage?.trim()) {
          throw new Error(result.error || "The agent returned no response.");
        }
        message = result.lastMessage;
        completedTurn = turn;
        if (result.final?.backgroundWork?.count) {
          const work = await wait(agent.backgroundWork.list());
          await wait(Promise.all(work.map(item => agent.backgroundWork.stop(item))));
        }
      } catch (error) {
        lifetime.throwIfAborted();
        if (pausedTurn < 0) pause("failed", error instanceof Error ? error.message : String(error));
        continue;
      }
      if (pausedTurn >= 0 || turn !== completedTurn) continue;
      lifetime.throwIfAborted();
      if (afterTurn) {
        // Wait for checkout commands to settle before the run releases its checkout on stop.
        let followUp: string | undefined;
        try {
          followUp = await afterTurn(message);
        } catch (error) {
          if (!lifetime.aborted && pausedTurn < 0 && turn === completedTurn) {
            settled = true;
            update("finished", agent.id);
          }
          throw error;
        }
        lifetime.throwIfAborted();
        if (pausedTurn >= 0 || turn !== completedTurn) continue;
        if (followUp !== undefined) {
          nextPrompt = followUp;
          continue;
        }
      }
      settled = true;
      update("finished", agent.id);
      return message;
    }
  } catch (error) {
    if (signal.aborted) update("stopped", agent.id);
    else if (!settled || observation.signal.aborted) update("failed", agent.id, String(error));
    throw error;
  } finally {
    unsubscribe?.();
    if (!settled || signal.aborted) void close();
    if (archive) await archive;
  }
}
