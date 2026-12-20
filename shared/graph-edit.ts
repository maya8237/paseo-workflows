import { graphNode, type GraphNode, type WorkflowGraph } from "./graph";

export function graphNodeId(nodes: readonly GraphNode[], prefix = "node") {
  let index = 1;
  while (nodes.some(node => node.id === `${prefix}-${index}`)) index++;
  return `${prefix}-${index}`;
}

export function graphConnectionTarget(nodes: readonly GraphNode[], positions: readonly { x: number; y: number }[], source: string,
  endpoint: { x: number; y: number }, tileSize = 92): GraphNode | undefined {
  return nodes.find((node, index) => node.id !== source && endpoint.x >= positions[index].x - 20
    && endpoint.x <= positions[index].x + tileSize + 12 && endpoint.y >= positions[index].y - 12
    && endpoint.y <= positions[index].y + tileSize + 12);
}

export function connectGraphNodes(graph: WorkflowGraph, source: string, port: "next" | "failure", target: string): WorkflowGraph {
  return { ...graph, nodes: graph.nodes.map(node => node.id === source
    ? { ...node, [port]: target, ...(port === "failure" ? { continueOnFailure: false } : {}) } : node) };
}

export function graphClipboard(nodes: readonly GraphNode[], selected: readonly string[], entry?: string | null) {
  const copied = nodes.filter(node => selected.includes(node.id));
  // Cycles have no node without incoming edges. Keep the selected start first as the paste fallback.
  copied.sort((a, b) => Number(b.id === entry) - Number(a.id === entry));
  return JSON.stringify({ format: "paseo-workflow-nodes", version: 1, nodes: copied });
}

export function readGraphClipboard(text: string): GraphNode[] {
  if (text.length > 1_000_000) throw new Error("Copied nodes exceed 1 MB.");
  let parsed;
  try { parsed = JSON.parse(text); }
  catch { throw new Error("Copy workflow nodes before pasting."); }
  if (!parsed || typeof parsed !== "object" || parsed.format !== "paseo-workflow-nodes" || parsed.version !== 1 || !Array.isArray(parsed.nodes)
    || !parsed.nodes.length || parsed.nodes.length > 100) throw new Error("Copy workflow nodes before pasting.");
  const nodes = parsed.nodes.map((value: unknown) => graphNode.parse(value));
  if (new Set(nodes.map((node: GraphNode) => node.id)).size !== nodes.length) throw new Error("Copied nodes have duplicate IDs.");
  return nodes;
}

export function pasteGraphNodes(graph: WorkflowGraph, copied: readonly GraphNode[], after?: string) {
  if (!copied.length) throw new Error("Select or copy workflow nodes before pasting.");
  if (graph.nodes.length + copied.length > 100) throw new Error("A workflow supports at most 100 nodes. Remove nodes before pasting.");
  if (new Set(copied.map(node => node.id)).size !== copied.length) throw new Error("Copied nodes have duplicate IDs.");
  const occupied = [...graph.nodes, ...copied];
  const ids = new Map<string, string>();
  for (const node of copied) {
    const id = graphNodeId(occupied);
    ids.set(node.id, id); occupied.push({ ...node, id });
  }
  const pasted = copied.map(node => ({ ...structuredClone(node), id: ids.get(node.id)!,
    name: node.name ? `${node.name.slice(0, 85)} copy` : undefined,
    next: node.next ? ids.get(node.next) ?? null : null,
    failure: node.failure ? ids.get(node.failure) ?? null : node.failure,
    position: node.position ? { x: node.position.x + 48, y: node.position.y + 48 } : undefined,
  }));
  // Preserve internal wiring. External links are deliberately dropped, so a copied branch cannot execute unrelated original nodes.
  const previous = graph.nodes.find(node => node.id === after);
  const incoming = new Set(pasted.flatMap(node => [node.next, node.failure].filter(Boolean)));
  const entry = pasted.find(node => !incoming.has(node.id)) ?? pasted[0];
  const linear = Boolean(linearGraphOrder({ entry: entry.id, nodes: pasted }));
  const tail = pasted.find(node => !node.next);
  if (previous && linear && tail) tail.next = previous.next;
  return { graph: { ...graph, entry: graph.entry ?? entry.id,
    nodes: [...graph.nodes.map(node => node.id === after && linear ? { ...node, next: entry.id } : node), ...pasted] },
    ids: pasted.map(node => node.id) };
}

export function removeGraphNodes(graph: WorkflowGraph, ids: readonly string[]): WorkflowGraph {
  const removed = new Set(ids);
  const nextSurvivor = (id: string | null | undefined): string | null => {
    const visited = new Set<string>();
    while (id && removed.has(id)) {
      if (visited.has(id)) return null;
      visited.add(id); id = graph.nodes.find(node => node.id === id)?.next;
    }
    return id ?? null;
  };
  return { ...graph, entry: nextSurvivor(graph.entry), nodes: graph.nodes.filter(node => !removed.has(node.id))
    .map(node => ({ ...node, next: nextSurvivor(node.next), failure: node.failure ? nextSurvivor(node.failure) : node.failure })) };
}

export function linearGraphOrder(graph: WorkflowGraph): string[] | undefined {
  if (graph.nodes.some(node => node.failure || node.kind !== "step")) return;
  const order: string[] = [];
  let next = graph.entry;
  while (next) {
    if (order.includes(next)) return;
    const node = graph.nodes.find(node => node.id === next);
    if (!node) return;
    order.push(next); next = node.next;
  }
  return order.length === graph.nodes.length ? order : undefined;
}

export function moveGraphNode(graph: WorkflowGraph, id: string, offset: -1 | 1): WorkflowGraph {
  const order = linearGraphOrder(graph);
  if (!order) throw new Error("Use connections to reorder a workflow with branches or retries.");
  const index = order.indexOf(id); const target = index + offset;
  if (index < 0 || target < 0 || target >= order.length) return graph;
  [order[index], order[target]] = [order[target], order[index]];
  return { ...graph, entry: order[0] ?? null, nodes: order.map((id, index) => ({ ...graph.nodes.find(node => node.id === id)!, next: order[index + 1] ?? null })) };
}
