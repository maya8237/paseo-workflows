import assert from "node:assert/strict";
import test from "node:test";
import { resolveProvider, runWorkflowAgent, selectConfiguredModel, selectDefaultModel, selectProviderMode } from "../server/agents";
import { AgentReplyNeededError } from "../server/agent-reply-needed";

const entries = [
  { provider: "codex", enabled: true, status: "ready" },
  { provider: "claude", enabled: true, status: "ready" },
  { provider: "pi", enabled: true, status: "loading" },
] as Parameters<typeof resolveProvider>[1];

test("Paseo default follows the first enabled ready provider in snapshot order", () => {
  assert.equal(resolveProvider("paseo-default", entries), "codex");
  assert.equal(resolveProvider("paseo-default", entries.slice(1)), "claude");
  assert.equal(resolveProvider("claude", entries), "claude", "explicit provider selection is retained");
  assert.equal(resolveProvider("paseo-default", [{ ...entries[2], enabled: false }]), undefined);
});

test("provider default model wins over the first selectable model", () => {
  const models = [
    { id: "hidden", provider: "claude", label: "Hidden", isSelectable: false },
    { id: "first", provider: "claude", label: "First" },
    { id: "default", provider: "claude", label: "Default", isDefault: true },
  ] as NonNullable<Parameters<typeof selectDefaultModel>[0]>;
  assert.equal(selectDefaultModel(models)?.id, "default");
  assert.equal(selectDefaultModel(models.slice(0, 2))?.id, "first");
});

test("stale or unavailable explicit models fall back to the provider default", () => {
  const models = [
    { id: "hidden", provider: "claude", label: "Hidden", isSelectable: false },
    { id: "first", provider: "claude", label: "First" },
    { id: "default", provider: "claude", label: "Default", isDefault: true },
  ] as NonNullable<Parameters<typeof selectDefaultModel>[0]>;
  assert.equal(selectConfiguredModel(models, "claude", "removed-model")?.id, "default");
  assert.equal(selectConfiguredModel(models, "claude", "claude/removed-model")?.id, "default");
  assert.equal(selectConfiguredModel(models, "claude", "first")?.id, "first");
  assert.equal(selectConfiguredModel(models, "claude", "hidden")?.id, "default");
});

test("Claude's read-only agents use its explicit-approval mode so MCP tools can be approved", () => {
  const claude = { provider: "claude", enabled: true, status: "ready", modes: [
    { id: "default", label: "Always Ask" },
    { id: "acceptEdits", label: "Accept edits" },
  ], defaultModeId: "default" } as NonNullable<Parameters<typeof selectProviderMode>[0]>;
  assert.equal(selectProviderMode(claude, "read-only"), "default");
  assert.equal(selectProviderMode(claude, "read-only", "claude"), "default", "explicit Claude/model keys use Claude mode mapping");
  assert.equal(selectProviderMode(claude, "acceptEdits"), "acceptEdits");
  const bypassDefault = { ...claude,
    modes: [...(claude.modes ?? []), { id: "bypassPermissions", label: "Bypass" }], defaultModeId: "bypassPermissions" };
  assert.equal(selectProviderMode(bypassDefault, "read-only"), "bypassPermissions", "stock roles follow the configured Paseo default");
  assert.equal(selectProviderMode(bypassDefault, "bypassPermissions"), "bypassPermissions", "explicit bypass mode is retained");
  const noApprovalMode = { ...claude, modes: [{ id: "auto", label: "Auto" }], defaultModeId: "missing" } as NonNullable<Parameters<typeof selectProviderMode>[0]>;
  assert.equal(selectProviderMode(noApprovalMode, "read-only"), undefined);
  assert.equal(selectProviderMode(undefined, "read-only", "claude"), undefined, "missing Claude catalog data must not send a Codex mode ID");
  assert.equal(selectProviderMode(undefined, "read-only"), "read-only");
});

test("automatic Planner on Codex keeps read-only sandbox instead of bypass permissions", async () => {
  let created: unknown;
  const agent = { id: "planner-chat",
    timeline: { subscribe: () => Object.assign(() => {}, { ready: Promise.resolve() }) },
    run: async () => ({ status: "idle", final: null, error: null, lastMessage: "Plan only." }),
    archive: async () => {},
  };
  const workspace = { directory: "/tmp", agents: { create: async (options: unknown) => { created = options; return agent; } } } as unknown as Parameters<typeof runWorkflowAgent>[0];
  const providers = {
    waitForReady: async () => ({ entries: [{ provider: "codex", enabled: true, status: "ready",
      modes: [{ id: "auto" }, { id: "bypassPermissions" }] }] }),
    listModels: async () => ({ models: [{ id: "test", provider: "codex", label: "Test", isDefault: true }] }),
  } as unknown as Parameters<typeof runWorkflowAgent>[1];
  const config = { id: "planner", name: "Planner", provider: "codex", mode: "read-only", instructions: "", skills: [] };
  await runWorkflowAgent(workspace, providers, config, "Plan", "Planner", new AbortController().signal,
    () => {}, () => {}, undefined, undefined, true);
  assert.deepEqual((created as { config: unknown }).config,
    { provider: "codex/test", modeId: "auto", options: { sandbox_mode: "read-only" } });
});

test("a timed-out wait keeps following an active agent without sending the prompt again", async () => {
  let runs = 0;
  let waits = 0;
  const updates: string[] = [];
  const logs: string[] = [];
  const agent = {
    id: "working-agent",
    timeline: { subscribe(listener: (event: { event: { type: string; provider: string } }) => void) {
      listener({ event: { type: "turn_started", provider: "codex" } });
      return Object.assign(() => {}, { ready: Promise.resolve() });
    } },
    run: async () => { runs++; return { status: "timeout", final: null, error: null, lastMessage: null }; },
    refresh: async () => ({ agent: { status: "running", pendingPermissions: [], lastError: null } }),
    waitForFinish: async () => { waits++; return { status: "idle", final: null, error: null, lastMessage: "Finished the work." }; },
    archive: async () => {},
  };
  const workspace = { directory: "/tmp", agents: { create: async () => agent } } as unknown as Parameters<typeof runWorkflowAgent>[0];
  const providers = { listModels: async () => ({ models: [{ id: "test", provider: "codex", label: "Test", isDefault: true }] }) } as unknown as Parameters<typeof runWorkflowAgent>[1];
  const config = { id: "worker", name: "Worker", provider: "codex", mode: "auto", instructions: "", skills: [] };
  const result = await runWorkflowAgent(workspace, providers, config, "Do the work", "Worker", new AbortController().signal,
    phase => updates.push(phase), message => logs.push(message));
  assert.equal(result, "Finished the work.");
  assert.equal(runs, 1);
  assert.equal(waits, 1);
  assert.ok(logs.some(message => message.includes("still working")));
  assert.ok(!updates.includes("failed"));
});

test("a reviewer missing its verdict waits for a user reply in the same chat", async () => {
  let listener: ((event: { event: { type: "turn_started"; provider: "codex" } }) => void) | undefined;
  let runs = 0;
  let waited = 0;
  let notices = 0;
  const phases: string[] = [];
  const agent = {
    id: "reviewer-chat",
    timeline: { subscribe(next: typeof listener) {
      listener = next;
      return Object.assign(() => {}, { ready: Promise.resolve() });
    } },
    run: async () => {
      runs++;
      listener?.({ event: { type: "turn_started", provider: "codex" } });
      return { status: "idle", final: null, error: null, lastMessage: "I am still checking." };
    },
    waitForFinish: async () => {
      waited++;
      return { status: "idle", final: null, error: null, lastMessage: "APPROVE\nLooks good." };
    },
    archive: async () => {},
  };
  const workspace = { directory: "/tmp", agents: { create: async () => agent } } as unknown as Parameters<typeof runWorkflowAgent>[0];
  const providers = { listModels: async () => ({ models: [{ id: "test", provider: "codex", label: "Test", isDefault: true }] }) } as unknown as Parameters<typeof runWorkflowAgent>[1];
  const config = { id: "reviewer", name: "Reviewer", provider: "codex", mode: "auto", instructions: "", skills: [] };
  let missing = 0;
  const result = await runWorkflowAgent(workspace, providers, config, "Review", "Reviewer", new AbortController().signal,
    phase => {
      phases.push(phase);
      if (phase === "input") queueMicrotask(() => listener?.({ event: { type: "turn_started", provider: "codex" } }));
    }, () => {}, async message => {
      if (message.startsWith("APPROVE")) return;
      if (++missing === 3) throw new AgentReplyNeededError("Send a verdict in this chat.");
      return "Reply with APPROVE or BLOCK.";
    }, () => { notices++; });
  assert.equal(result, "APPROVE\nLooks good.");
  assert.equal(runs, 3);
  assert.equal(waited, 1);
  assert.ok(phases.includes("input"));
  assert.equal(notices, 1);
});

test("automatic review retries missing verdicts without pausing for a user", async () => {
  let listener: ((event: { event: { type: "turn_started"; provider: "codex" } }) => void) | undefined;
  let runs = 0;
  const phases: string[] = [];
  const agent = {
    id: "auto-reviewer", timeline: { subscribe(next: typeof listener) {
      listener = next; return Object.assign(() => {}, { ready: Promise.resolve() });
    } },
    run: async () => {
      listener?.({ event: { type: "turn_started", provider: "codex" } });
      return { status: "idle", final: null, error: null, lastMessage: ++runs < 5 ? "Still reviewing." : "APPROVE\nDone." };
    },
    archive: async () => {},
  };
  const workspace = { directory: "/tmp", agents: { create: async () => agent } } as unknown as Parameters<typeof runWorkflowAgent>[0];
  const providers = {
    waitForReady: async () => ({ entries: [{ provider: "codex", enabled: true, status: "ready", modes: [{ id: "bypassPermissions" }] }] }),
    listModels: async () => ({ models: [{ id: "test", provider: "codex", label: "Test", isDefault: true }] }),
  } as unknown as Parameters<typeof runWorkflowAgent>[1];
  const config = { id: "reviewer", name: "Reviewer", provider: "codex", mode: "auto", instructions: "", skills: [] };
  let missing = 0;
  const result = await runWorkflowAgent(workspace, providers, config, "Review", "Reviewer", new AbortController().signal,
    phase => phases.push(phase), () => {}, async message => {
      if (message.startsWith("APPROVE")) return;
      if (++missing >= 3) throw new AgentReplyNeededError("Need verdict.");
      return "Reply with APPROVE or BLOCK.";
    }, undefined, true);
  assert.equal(result, "APPROVE\nDone.");
  assert.equal(runs, 5);
  assert.ok(!phases.includes("input"));
});

test("automatic mode resolves a provider question without waiting for the user", async () => {
  let listener: ((event: { event: { type: string; provider: "codex"; request?: { id: string; kind: "question"; title: string } } }) => void) | undefined;
  let pending = true;
  let denied = "";
  const phases: string[] = [];
  const request = { id: "question-1", kind: "question" as const, title: "Which item?" };
  const agent = {
    id: "auto-question", timeline: { subscribe(next: typeof listener) {
      listener = next; return Object.assign(() => {}, { ready: Promise.resolve() });
    } },
    run: async () => {
      listener?.({ event: { type: "turn_started", provider: "codex" } });
      listener?.({ event: { type: "permission_requested", provider: "codex", request } });
      return { status: "permission", final: null, error: null, lastMessage: null };
    },
    respondToPermission: async ({ response }: { response: { behavior: string; message: string } }) => {
      denied = response.message; pending = false;
    },
    refresh: async () => ({ agent: { status: "running", pendingPermissions: pending ? [request] : [], lastError: null } }),
    waitForFinish: async () => ({ status: "idle", final: null, error: null, lastMessage: "Used the task's item." }),
    archive: async () => {},
  };
  const workspace = { directory: "/tmp", agents: { create: async () => agent } } as unknown as Parameters<typeof runWorkflowAgent>[0];
  const providers = {
    waitForReady: async () => ({ entries: [{ provider: "codex", enabled: true, status: "ready", modes: [{ id: "bypassPermissions" }] }] }),
    listModels: async () => ({ models: [{ id: "test", provider: "codex", label: "Test", isDefault: true }] }),
  } as unknown as Parameters<typeof runWorkflowAgent>[1];
  const config = { id: "fetcher", name: "Fetcher", provider: "codex", mode: "auto", instructions: "", skills: [] };
  const result = await runWorkflowAgent(workspace, providers, config, "Fetch", "Fetcher", new AbortController().signal,
    phase => phases.push(phase), () => {}, undefined, undefined, true);
  assert.equal(result, "Used the task's item.");
  assert.match(denied, /Choose a reasonable default/);
  assert.ok(!phases.includes("permission"));
});
