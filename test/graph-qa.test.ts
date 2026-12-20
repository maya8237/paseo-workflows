import assert from "node:assert/strict";
import { test } from "node:test";
import { template, workflowLibrary, type GraphNode, type Workflow } from "../shared/builder";
import { initialGraphState, runGraph, type GraphHooks } from "../server/graph-runner";

const node = (id: string, next: string | null = null): GraphNode => ({ id, kind: "step", next,
  step: { stage: "check", enabled: true, agentId: null, before: [], after: [], commands: [] } });
const condition = (id: string, next: string | null, failure?: string): GraphNode => ({ ...node(id, next), kind: "condition", failure,
  step: { ...node(id).step, commands: [{ executable: "node", args: ["-e", "process.exit(1)"], timeoutSeconds: 5 }] } });
const workflow = (id: string, entry: string, nodes: GraphNode[]): Workflow => ({ ...template("empty", id, id), graph: { entry, nodes } });
const catalog = (...workflows: Workflow[]) => ({ ...workflowLibrary.schema.parse({}), workflows });
function hooks(overrides: Partial<GraphHooks> = {}): GraphHooks {
  return { signal: new AbortController().signal, checkpoint: async () => {}, progress: () => {},
    execute: async () => {}, condition: async () => true, callHook: async () => {}, ...overrides };
}

test("independent graph QA: traversal follows IDs, repeated stages run, disabled steps bypass", async () => {
  const disabled = node("skip", "second"); disabled.step.enabled = false;
  const entry = workflow("main", "first", [node("second"), disabled, node("first", "skip")]);
  const trace: string[] = [];
  await runGraph(entry, catalog(entry), initialGraphState(entry), hooks({ execute: async (_workflow, node) => { trace.push(node.id); } }));
  assert.deepEqual(trace, ["first", "second"]);
});

test("independent graph QA: failed conditions fail or take bounded retry and limit exits", async () => {
  const noExit = workflow("failed", "check", [condition("check", null)]);
  await assert.rejects(runGraph(noExit, catalog(noExit), initialGraphState(noExit), hooks({ condition: async () => false })), /Condition check failed/);
  const retry: GraphNode = { ...node("retry", "check"), kind: "retry", maxVisits: 2, failure: "limit" };
  const entry = workflow("bounded", "check", [condition("check", null, "retry"), retry, node("limit")]);
  const state = initialGraphState(entry); let checks = 0; const trace: string[] = [];
  await runGraph(entry, catalog(entry), state, hooks({ condition: async () => { checks++; return false; }, execute: async (_workflow, node) => { trace.push(node.id); } }));
  assert.equal(checks, 3, "Initial attempt plus two retry visits.");
  assert.deepEqual(trace, ["limit"]);
  assert.equal(state.stack.length, 0);
});

test("a failed node can continue to its normal next node and reports the failure", async () => {
  const entry = workflow("continue", "first", [{ ...node("first", "second"), continueOnFailure: true }, node("second")]);
  const trace: string[] = []; const failures: string[] = [];
  await runGraph(entry, catalog(entry), initialGraphState(entry), hooks({
    execute: async (_workflow, item) => { trace.push(item.id); if (item.id === "first") throw new Error("optional check failed"); },
    continuedFailure: (_workflow, item, reason) => failures.push(`${item.id}: ${reason}`),
  }));
  assert.deepEqual(trace, ["first", "second"]);
  assert.deepEqual(failures, ["first: optional check failed"]);
});

test("continue on failure also handles false conditions and called workflow failures", async () => {
  const gate = { ...condition("gate", "call"), continueOnFailure: true };
  const call = { ...node("call", "done"), continueOnFailure: true };
  call.step.stage = "call"; call.step.targetWorkflowId = "child";
  const parent = workflow("parent", "gate", [gate, call, node("done")]);
  const child = workflow("child", "broken", [node("broken")]);
  const trace: string[] = []; const failures: string[] = [];
  await runGraph(parent, catalog(parent, child), initialGraphState(parent), hooks({
    condition: async () => false,
    execute: async (_workflow, item) => { trace.push(item.id); if (item.id === "broken") throw new Error("child failed"); },
    continuedFailure: (_workflow, item) => failures.push(item.id),
  }));
  assert.deepEqual(trace, ["broken", "done"]);
  assert.deepEqual(failures, ["gate", "call"]);
});

test("independent graph QA: disabled retry exits instead of looping and cannot hide an execution failure", async () => {
  const retry: GraphNode = { ...node("retry", "work"), kind: "retry", maxVisits: 2 };
  retry.step.enabled = false;
  const work = node("work"); work.failure = "retry";
  const entry = workflow("disabled-retry", "work", [work, retry]);
  let calls = 0;
  await assert.rejects(runGraph(entry, catalog(entry), initialGraphState(entry), hooks({ execute: async () => { calls++; throw new Error("Check failed"); } })), /disabled/);
  assert.equal(calls, 1);
});

test("independent graph QA: nested child failure reaches nearest call failure and returns to caller continuation", async () => {
  const call = node("call", "done"); call.step.stage = "call"; call.step.targetWorkflowId = "child"; call.failure = "recovery";
  const parent = workflow("parent", "call", [call, node("recovery", "done"), node("done")]);
  const nested = node("nested"); nested.step.stage = "call"; nested.step.targetWorkflowId = "grandchild";
  const child = workflow("child", "nested", [nested]);
  const grandchild = workflow("grandchild", "fail", [node("fail")]);
  const trace: string[] = [];
  await runGraph(parent, catalog(parent, child, grandchild), initialGraphState(parent), hooks({
    callHook: async (workflow, node, position) => { trace.push(`${workflow.id}/${node.id}/${position}`); },
    execute: async (workflow, node) => { trace.push(`${workflow.id}/${node.id}`); if (workflow.id === "grandchild") throw new Error("Grandchild failure"); },
  }));
  assert.deepEqual(trace, ["parent/call/before", "child/nested/before", "grandchild/fail", "parent/recovery", "parent/done"]);
});

test("independent graph QA: cancellation keeps nested call stack and resumes active node without replaying completed nodes", async () => {
  const call = node("call", "end"); call.step.stage = "call"; call.step.targetWorkflowId = "child";
  const parent = workflow("parent", "call", [call, node("end")]);
  const child = workflow("child", "first", [node("first", "second"), { ...node("second"), maxVisits: 1 }]);
  const state = initialGraphState(parent); const trace: string[] = [];
  let persisted = structuredClone(state);
  const controller = new AbortController();
  const h = hooks({ signal: controller.signal, checkpoint: async () => { persisted = structuredClone(state); },
    execute: async (workflow, node) => { trace.push(`${workflow.id}/${node.id}`); if (node.id === "second") { controller.abort(new Error("Cancelled")); controller.signal.throwIfAborted(); } },
  });
  await assert.rejects(runGraph(parent, catalog(parent, child), state, h), /Cancelled/);
  assert.equal(persisted.stack.length, 2);
  assert.equal(persisted.stack[1].nodeId, "second");
  assert.equal(persisted.stack[1].visits.second, 0);
  await runGraph(parent, catalog(parent, child), persisted, hooks({ execute: async (workflow, node) => { trace.push(`${workflow.id}/${node.id}`); } }));
  assert.deepEqual(trace, ["child/first", "child/second", "child/second", "parent/end"]);
});

test("independent graph QA: successful calls run after hooks before the next caller node", async () => {
  const call = node("call", "after"); call.step.stage = "call"; call.step.targetWorkflowId = "child";
  const parent = workflow("parent", "call", [call, node("after")]); const child = workflow("child", "inside", [node("inside")]);
  const trace: string[] = [];
  await runGraph(parent, catalog(parent, child), initialGraphState(parent), hooks({
    callHook: async (_workflow, _node, position) => { trace.push(position); }, execute: async (_workflow, node) => { trace.push(node.id); },
  }));
  assert.deepEqual(trace, ["before", "inside", "after", "after"]);
});

test("independent graph QA: failed after-call hook follows that call's failure connection", async () => {
  const call = node("call", "success"); call.step.stage = "call"; call.step.targetWorkflowId = "child"; call.failure = "recover";
  const parent = workflow("parent", "call", [call, node("success"), node("recover")]);
  const child = workflow("child", "inside", [node("inside")]);
  const trace: string[] = [];
  await runGraph(parent, catalog(parent, child), initialGraphState(parent), hooks({
    callHook: async (_workflow, _node, position) => { if (position === "after") throw new Error("After hook failed"); },
    execute: async (_workflow, node) => { trace.push(node.id); },
  }));
  assert.deepEqual(trace, ["inside", "recover"]);
});

test("independent graph QA: false condition without diagnostic output cannot silently pass a disabled retry", async () => {
  const retry: GraphNode = { ...node("retry", "condition"), kind: "retry", maxVisits: 2 };
  retry.step.enabled = false;
  const entry = workflow("main", "condition", [condition("condition", null, "retry"), retry]);
  let calls = 0;
  await assert.rejects(runGraph(entry, catalog(entry), initialGraphState(entry), hooks({ condition: async () => { calls++; return false; } })), /disabled/);
  assert.equal(calls, 1);
});
