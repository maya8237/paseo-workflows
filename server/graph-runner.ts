import { WorkflowInvariantError } from "./invariant-error";
import { callTargetId, type Catalog, type GraphNode, type Workflow } from "../shared/builder";
import { graphIssue, migrateWorkflowGraph } from "../shared/graph";

export type GraphFrame = { workflowId: string; nodeId: string | null; visits: Record<string, number>; afterCall?: string };
export type GraphState = { stack: GraphFrame[]; context: string; feedback: string; transitions: number };
export type GraphHooks = {
  signal: AbortSignal;
  route?: "github" | "gitlab";
  checkpoint: () => Promise<void>;
  progress: (workflow: Workflow, node: GraphNode) => void;
  continuedFailure?: (workflow: Workflow, node: GraphNode, reason: string) => void;
  execute: (workflow: Workflow, node: GraphNode, state: GraphState) => Promise<void>;
  condition: (workflow: Workflow, node: GraphNode) => Promise<boolean>;
  callHook: (workflow: Workflow, node: GraphNode, position: "before" | "after") => Promise<void>;
};

export function initialGraphState(workflow: Workflow): GraphState {
  return { stack: [{ workflowId: workflow.id, nodeId: migrateWorkflowGraph(workflow).graph!.entry, visits: {} }], context: "", feedback: "", transitions: 0 };
}

// Traversal and checkpoints use node IDs, never stage names or array order.
export async function runGraph(entry: Workflow, catalog: Catalog, state: GraphState, h: GraphHooks) {
  const failed = (workflow: Workflow, node: GraphNode, error: unknown) => {
    const reason = (error instanceof Error ? error.message : String(error)).slice(0, 16000);
    state.feedback = reason;
    if (!node.failure && node.continueOnFailure) h.continuedFailure?.(workflow, node, reason);
    return node.failure ?? (node.continueOnFailure ? node.next : null);
  };
  const prepared = (workflow: Workflow) => {
    const migrated = migrateWorkflowGraph(workflow);
    // A run paused inside the old grouped delivery node must finish on the
    // topology it checkpointed, even though newly opened runs see real nodes.
    const active = state.stack.find(frame => frame.workflowId === workflow.id);
    return active?.nodeId && workflow.graph?.nodes.some(node => node.id === active.nodeId)
      && !migrated.graph?.nodes.some(node => node.id === active.nodeId) ? workflow : migrated;
  };
  const workflows = new Map(catalog.workflows.map(workflow => [workflow.id, prepared(workflow)]));
  workflows.set(entry.id, prepared(entry));
  while (state.stack.length) {
    try {
      h.signal.throwIfAborted();
      const frame = state.stack.at(-1)!;
      const workflow = workflows.get(frame.workflowId);
      if (!workflow) throw new Error(`Called workflow ${frame.workflowId} is unavailable.`);
      const graph = workflow.graph!;
      const issue = graphIssue(graph);
      if (issue) throw new Error(`${workflow.name}: ${issue}`);
      const nodes = new Map(graph.nodes.map(node => [node.id, node]));
      if (frame.afterCall) {
        const call = nodes.get(frame.afterCall);
        if (!call) throw new Error("The saved call node is unavailable.");
        try { await h.callHook(workflow, call, "after"); }
        catch (error) {
          if (error instanceof WorkflowInvariantError) throw error;
          h.signal.throwIfAborted();
          if (!call.failure && !call.continueOnFailure) throw error;
          frame.nodeId = failed(workflow, call, error);
        }
        delete frame.afterCall;
        await h.checkpoint();
      }
      if (frame.nodeId === null) {
        state.stack.pop();
        await h.checkpoint();
        continue;
      }
      const node = nodes.get(frame.nodeId);
      if (!node) throw new Error(`The saved node ${frame.nodeId} is unavailable.`);
      if (++state.transitions > 10000) throw new Error("The graph exceeded its 10,000 node execution limit.");
      h.progress(workflow, node);
      if (!node.step.enabled) {
        if (node.kind === "retry" && !node.failure && state.feedback) throw new Error(`Retry ${node.name ?? node.id} is disabled. ${state.feedback.slice(0, 600)}`);
        frame.nodeId = node.kind === "retry" ? node.failure ?? null : node.next;
        await h.checkpoint(); continue;
      }
      frame.visits[node.id] = (frame.visits[node.id] ?? 0) + 1;
      await h.checkpoint();
      if (node.kind === "retry") {
        if (frame.visits[node.id] > node.maxVisits!) {
          if (!node.failure) throw new Error(`Retry ${node.name ?? node.id} exhausted ${node.maxVisits} attempts. ${state.feedback.slice(0, 600)}`);
          frame.nodeId = node.failure;
        } else frame.nodeId = node.next;
        await h.checkpoint(); continue;
      }
      if (node.maxVisits && frame.visits[node.id] > node.maxVisits) throw new Error(`Node ${node.name ?? node.id} exceeded its visit limit.`);
      try {
        if (node.kind === "condition") {
          const passed = await h.condition(workflow, node);
          if (!passed) {
            state.feedback ||= `Condition ${node.name ?? node.id} failed.`;
            if (!node.failure && !node.continueOnFailure) throw new Error(`Condition ${node.name ?? node.id} failed. ${state.feedback.slice(0, 600)}`);
          }
          frame.nodeId = passed ? node.next : failed(workflow, node, state.feedback);
        }
        else if (node.kind === "step" && node.step.stage === "call") {
          const targetId = callTargetId(node.step, h.route);
          const target = targetId ? workflows.get(targetId) : undefined;
          if (targetId && !target) throw new Error(`Called workflow ${targetId} is unavailable.`);
          if (target?.enabled) {
            if (state.stack.some(parent => parent.workflowId === target.id)) throw new Error("Workflow calls form a loop.");
            await h.callHook(workflow, node, "before");
            frame.nodeId = node.next;
            frame.afterCall = node.id;
            state.stack.push({ workflowId: target.id, nodeId: target.graph!.entry, visits: {} });
          } else frame.nodeId = node.next;
        } else {
          await h.execute(workflow, node, state);
          frame.nodeId = node.next;
        }
      } catch (error) {
        if (error instanceof WorkflowInvariantError) throw error;
        if (h.signal.aborted) {
          frame.visits[node.id]--;
          state.transitions--;
          await h.checkpoint();
        }
        h.signal.throwIfAborted();
        if (!node.failure && !node.continueOnFailure) throw error;
        frame.nodeId = failed(workflow, node, error);
      }
      await h.checkpoint();
    } catch (error) {
      if (error instanceof WorkflowInvariantError) throw error;
      h.signal.throwIfAborted();
      let caught = false;
      while (state.stack.length > 1) {
        state.stack.pop();
        const caller = state.stack.at(-1)!;
        const owner = workflows.get(caller.workflowId)!;
        const call = owner.graph!.nodes.find(node => node.id === caller.afterCall);
        if (call && (call.failure || call.continueOnFailure)) {
          caller.nodeId = failed(owner, call, error);
          delete caller.afterCall;
          caught = true;
          await h.checkpoint();
          break;
        }
      }
      if (!caught) throw error;
    }
  }
}
