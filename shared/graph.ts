import { workflowNodes, type Workflow, type Step, type WorkflowGraph, type GraphNode } from "./builder";
export { graphNode, workflowGraph } from "./builder";
export type { GraphNode, WorkflowGraph } from "./builder";

export function graphIssue(graph: WorkflowGraph): string | undefined {
  const nodes = new Map(graph.nodes.map(node => [node.id, node]));
  if (nodes.size !== graph.nodes.length) return "Each node needs a unique ID.";
  if (!graph.nodes.length) return graph.entry === null ? undefined : "Choose an existing start node.";
  if (!graph.entry || !nodes.has(graph.entry)) return "Choose an existing start node.";
  for (const node of graph.nodes) {
    for (const target of [node.next, node.failure]) {
      if (target && !nodes.has(target)) return `Node ${node.name ?? node.id} connects to a missing node.`;
    }
    if (node.kind === "condition" && !node.step.commands.length) return `Condition ${node.name ?? node.id} needs a command.`;
    if (node.kind === "retry" && (!node.maxVisits || !node.next)) return `Retry ${node.name ?? node.id} needs an attempt limit and a retry target.`;
    if (node.kind === "legacy-delivery" && !node.steps?.length) return `Delivery ${node.name ?? node.id} needs its saved delivery steps.`;
  }
  const reachable = new Set<string>();
  const reach = (id: string | null | undefined) => {
    if (!id || reachable.has(id)) return;
    reachable.add(id); const node = nodes.get(id)!;
    reach(node.next); reach(node.failure);
  };
  reach(graph.entry);
  if (reachable.size !== nodes.size) return "Some nodes are disconnected from the start. Connect or remove them.";
  // Every cycle must pass through a bounded Retry node. Step failures are never implicit loops.
  const visiting = new Set<string>(); const finished = new Set<string>();
  const cycle = (id: string): boolean => {
    if (visiting.has(id)) return true;
    if (finished.has(id)) return false;
    visiting.add(id); const node = nodes.get(id)!;
    const targets = node.kind === "retry" ? [node.failure] : [node.next, node.failure];
    if (targets.some(target => target && cycle(target))) return true;
    visiting.delete(id); finished.add(id); return false;
  };
  if (graph.nodes.some(node => cycle(node.id))) return "Connections contain a loop without a bounded Retry node.";
}

export function migrateWorkflowGraph(workflow: Workflow): Workflow {
  if (workflow.graph) {
    const [node] = workflow.graph.nodes;
    // Earlier editors saved Git Repair as one opaque node. Expand that
    // unbranched shape, carrying its edited step settings into real nodes.
    // Graphs with authored connections stay untouched.
    if (workflow.kind !== "default" && workflow.graph.nodes.length === 1 && workflow.graph.entry === node.id &&
      node.kind === "legacy-delivery" && !node.next && !node.failure && node.steps?.length) {
      const expanded = migrateWorkflowGraph({ ...workflow, graph: undefined, steps: node.steps });
      if (expanded.graph?.nodes.every(item => item.kind !== "legacy-delivery")) return expanded;
    }
    return workflow;
  }
  const ordered = workflowNodes(workflow).ordered;
  const nodes: GraphNode[] = [];
  const make = (step: Step): GraphNode => ({ id: `${step.stage}-1`, kind: "step", step: structuredClone(step), next: null });
  const placeholder = (stage: Step["stage"]): Step => ({ stage, enabled: true, agentId: null, before: [], after: [], commands: [] });
  // Git repair must be a real graph: Watch CI's failure edge enters a bounded
  // retry, and a fix returns through Commit, Review, Push, and Watch CI.
  // Keep incomplete older delivery definitions atomic so their semantics do
  // not change when an optional stage is absent or disabled.
  const repairStages = ["commit", "push", "watch", "fix"];
  if (workflow.kind !== "default" && repairStages.every(stage => ordered.some(step => step.stage === stage && step.enabled))) {
    const delivery = ordered.filter(step => step.stage !== "call" && step.stage !== "fix");
    const columns = ["branch", "commit", "review", "push", "mergeRequest", "watch"];
    for (const step of delivery) {
      const node = make(step);
      node.position = { x: 64 + columns.indexOf(step.stage) * 198, y: 110 };
      nodes.push(node);
    }
    const call = ordered.find(step => step.stage === "call");
    if (call) nodes.push({ ...make(call), position: { x: 64 + columns.length * 198, y: 110 } });
    for (const [index, node] of nodes.entries()) node.next = nodes[index + 1]?.id ?? null;
    const watch = nodes.find(node => node.step.stage === "watch")!;
    const reviewer = ordered.find(step => step.stage === "review" && step.enabled);
    const retry: GraphNode = { id: "retry-ci", kind: "retry", name: "CI repair limit", step: placeholder("check"),
      next: reviewer ? "review-ci" : "fix-1", maxVisits: workflow.rounds, position: { x: watch.position!.x, y: 330 } };
    const reviewFailure = reviewer && { ...make(reviewer), id: "review-ci", name: "Review failed CI",
      next: "fix-1", position: { x: watch.position!.x - 396, y: 330 } };
    const fix = { ...make(ordered.find(step => step.stage === "fix")!), name: "Fix failed CI",
      next: "commit-1", position: { x: watch.position!.x - 198, y: 330 } };
    watch.failure = retry.id;
    nodes.push(retry, ...(reviewFailure ? [reviewFailure] : []), fix);
    return { ...workflow, graph: { entry: nodes[0]?.id ?? null, nodes } };
  }
  const local = workflow.kind === "default" ? ordered.filter(step => !["fix", "branch", "commit", "push", "mergeRequest", "watch", "call"].includes(step.stage)) : [];
  for (const step of local) {
    const node = make(step);
    if (step.stage === "final" && !step.commands.length && ordered.find(item => item.stage === "check")?.enabled) {
      node.step.commands = structuredClone(ordered.find(item => item.stage === "check")!.commands);
    }
    nodes.push(node);
  }
  const delivery = ordered.filter(step => workflow.kind !== "default" ? step.stage !== "call" : ["branch", "commit", "push", "mergeRequest", "watch"].includes(step.stage));
  if (delivery.length) nodes.push({ id: "delivery-1", name: "Git delivery and CI repair", kind: "legacy-delivery", step: placeholder("watch"), steps: structuredClone(delivery), next: null });
  const call = ordered.find(step => step.stage === "call");
  if (call) nodes.push(make(call));
  for (const [index, node] of nodes.entries()) node.next = nodes[index + 1]?.id ?? null;
  const fix = ordered.find(step => step.stage === "fix");
  const verification = nodes.filter(node => ["check", "review", "final"].includes(node.step.stage));
  if (workflow.kind === "default" && fix?.enabled && workflow.rounds > 1 && verification.some(node => node.step.enabled)) {
    const retry: GraphNode = { id: "retry-verification", kind: "retry", name: "Retry verification", step: placeholder("check"), next: "fix-1", maxVisits: workflow.rounds - 1 };
    const fixer = make(fix); fixer.next = verification[0].id;
    for (const node of verification) if (node.step.enabled) node.failure = retry.id;
    nodes.push(retry, fixer);
  }
  return { ...workflow, graph: { entry: nodes[0]?.id ?? null, nodes } };
}
