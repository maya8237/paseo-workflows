import assert from "node:assert/strict";
import { test } from "node:test";
import { connectGraphNodes, graphClipboard, graphConnectionTarget, readGraphClipboard, pasteGraphNodes, removeGraphNodes, linearGraphOrder, moveGraphNode } from "../shared/graph-edit";
import { graphIssue, type GraphNode, type WorkflowGraph } from "../shared/graph";

const node = (id: string, next: string | null = null): GraphNode => ({ id, name: id, kind: "step", next,
  step: { stage: "check", enabled: true, agentId: null, before: ["setup"], after: [],
    commands: [{ executable: "node", args: ["-e", id], timeoutSeconds: 5 }] } });
const linear = (): WorkflowGraph => ({ entry: "a", nodes: [node("a", "b"), node("b", "c"), node("c")] });

test("copy and paste allocate distinct IDs, preserve configs, remap internal edges, and clear external targets", () => {
  const source = linear();
  source.nodes[1].failure = "a";
  const copied = readGraphClipboard(graphClipboard(source.nodes, ["b", "c"]));
  const result = pasteGraphNodes({ entry: null, nodes: [] }, copied);
  assert.equal(new Set(result.ids).size, 2);
  assert.ok(result.ids.every(id => !source.nodes.some(node => node.id === id)));
  assert.equal(result.graph.entry, result.ids[0]);
  assert.equal(result.graph.nodes[0].next, result.ids[1]);
  assert.equal(result.graph.nodes[0].failure, null, "Failure edge outside selection is never kept.");
  assert.deepEqual(result.graph.nodes[0].step, source.nodes[1].step);
  result.graph.nodes[0].step.commands[0].args.push("changed");
  assert.deepEqual(source.nodes[1].step.commands[0].args, ["-e", "b"]);
  assert.equal(graphIssue(result.graph), undefined);
  assert.throws(() => readGraphClipboard('{"format":"wrong","version":1,"nodes":[]}'));
  assert.throws(() => readGraphClipboard("x".repeat(1_000_001)), /1 MB/);
  assert.throws(() => readGraphClipboard(JSON.stringify({ format: "paseo-workflow-nodes", version: 1, nodes: [node("x"), node("x")] })), /duplicate/);
});

test("linear paste inserts after anchor without dropping existing continuation; orphan paste is visibly invalid", () => {
  const graph = linear();
  const result = pasteGraphNodes(graph, [node("copy-source")], "a");
  assert.equal(result.graph.nodes.find(node => node.id === "a")!.next, result.ids[0]);
  assert.equal(result.graph.nodes.find(node => node.id === result.ids[0])!.next, "b");
  assert.deepEqual(linearGraphOrder(result.graph), ["a", result.ids[0], "b", "c"]);
  assert.equal(graph.nodes[0].next, "b");
  assert.equal(graphIssue(result.graph), undefined);
  const disconnected = pasteGraphNodes(graph, [node("copy-source")]);
  assert.match(graphIssue(disconnected.graph)!, /disconnected/);
});

test("remove bypasses deleted nodes including entry and inbound failure links without mutating source", () => {
  const graph = linear();
  graph.nodes[0].failure = "b";
  const removed = removeGraphNodes(graph, ["b"]);
  assert.equal(removed.nodes[0].next, "c");
  assert.equal(removed.nodes[0].failure, "c");
  assert.equal(removed.entry, "a");
  assert.equal(graph.nodes[0].next, "b");
  assert.equal(removeGraphNodes(graph, ["a", "b"]).entry, "c");
  assert.deepEqual(removeGraphNodes(graph, ["a", "b", "c"]), { entry: null, nodes: [] });
});

test("moving a node rewires actual execution order and rejects ambiguous branched graphs", () => {
  const graph = linear();
  const moved = moveGraphNode(graph, "b", -1);
  assert.deepEqual(linearGraphOrder(moved), ["b", "a", "c"]);
  assert.equal(moved.entry, "b");
  assert.equal(graph.entry, "a");
  assert.equal(graphIssue(moved), undefined);
  assert.equal(moveGraphNode(graph, "a", -1), graph);
  graph.nodes[0].failure = "c";
  assert.equal(linearGraphOrder(graph), undefined);
  assert.throws(() => moveGraphNode(graph, "b", 1), /connections/);
});

test("connection drag resolves the node under the dropped endpoint and never links to its source", () => {
  const nodes = [node("source"), node("target"), node("other")];
  const positions = [{ x: 30, y: 40 }, { x: 220, y: 130 }, { x: 420, y: 130 }];
  assert.equal(graphConnectionTarget(nodes, positions, "source", { x: 250, y: 160 }), nodes[1]);
  assert.equal(graphConnectionTarget(nodes, positions, "source", { x: 50, y: 60 }), undefined,
    "Dropping back on the source must not create a self-link.");
  assert.equal(graphConnectionTarget(nodes, positions, "source", { x: 350, y: 160 }), undefined,
    "A drop outside all node hit regions must leave the connection unlinked.");
});

test("activating an output port can replace an existing connection", () => {
  const graph = linear();
  const updated = connectGraphNodes(graph, "a", "next", "c");
  assert.equal(updated.nodes.find(item => item.id === "a")?.next, "c");
  assert.equal(graph.nodes.find(item => item.id === "a")?.next, "b", "Editing a connection must not mutate the source graph.");
  assert.equal(connectGraphNodes(graph, "a", "failure", "c").nodes[0].failure, "c");
});

test("malformed and empty clipboard data fail safely without changing the graph", () => {
  const graph = linear();
  const before = structuredClone(graph);
  for (const text of ["", " ", "{broken", "null", "false", "42", '"copied"', "[]", "{}",
    JSON.stringify({ format: "paseo-workflow-nodes", version: 2, nodes: [node("x")] }),
    JSON.stringify({ format: "paseo-workflow-nodes", version: 1, nodes: [] }),
    JSON.stringify({ format: "paseo-workflow-nodes", version: 1, nodes: [{ id: "x" }] }),
  ]) assert.throws(() => readGraphClipboard(text), Error, text);
  assert.throws(() => pasteGraphNodes(graph, []), /Select or copy/);
  assert.throws(() => pasteGraphNodes(graph, [node("x"), node("x")]), /duplicate IDs/);
  assert.deepEqual(graph, before);
});

test("paste and duplicate enforce the 100-node limit before allocating or rewiring", () => {
  const nodes = Array.from({ length: 99 }, (_, index) => node(`n-${index}`, index < 98 ? `n-${index + 1}` : null));
  const graph: WorkflowGraph = { entry: nodes[0].id, nodes };
  const before = structuredClone(graph);
  const result = pasteGraphNodes(graph, [nodes[0]], nodes.at(-1)!.id);
  assert.equal(result.graph.nodes.length, 100);
  assert.equal(graphIssue(result.graph), undefined);
  assert.throws(() => pasteGraphNodes(result.graph, [result.graph.nodes[0]], result.graph.entry!), /100 nodes/);
  assert.throws(() => pasteGraphNodes(graph, nodes.slice(0, 2), graph.entry!), /100 nodes/);
  assert.throws(() => readGraphClipboard(JSON.stringify({ format: "paseo-workflow-nodes", version: 1,
    nodes: Array.from({ length: 101 }, (_, index) => node(`n-${index}`)) })), /Copy workflow nodes/);
  assert.deepEqual(graph, before);
});

test("duplicate repeated stages preserves independent settings and rewires by node ID", () => {
  const graph = linear();
  graph.nodes[0].position = { x: 10, y: 20 };
  const result = pasteGraphNodes(graph, graph.nodes.slice(0, 2), "c");
  assert.deepEqual(linearGraphOrder(result.graph), ["a", "b", "c", ...result.ids]);
  assert.ok(result.graph.nodes.every(item => item.step.stage === "check"));
  assert.equal(graphIssue(result.graph), undefined);
  const firstCopy = result.graph.nodes.find(item => item.id === result.ids[0])!;
  assert.deepEqual(firstCopy.position, { x: 58, y: 68 });
  assert.equal(firstCopy.name, "a copy");
  assert.deepEqual(firstCopy.step.before, ["setup"]);
  firstCopy.step.before.push("other-hook");
  assert.deepEqual(graph.nodes[0].step.before, ["setup"]);
  const reordered = moveGraphNode(result.graph, result.ids[0], -1);
  assert.deepEqual(linearGraphOrder(reordered), ["a", "b", result.ids[0], "c", result.ids[1]]);
  assert.equal(graphIssue(reordered), undefined);
});

test("nonlinear copied subgraphs retain branch and bounded retry wiring with fresh IDs", () => {
  const start = { ...node("branch", "work"), kind: "condition" as const, failure: "retry" };
  const work = node("work");
  const retry = { ...node("retry", "branch"), kind: "retry" as const, maxVisits: 3, failure: "outside" };
  const source: WorkflowGraph = { entry: "branch", nodes: [start, work, retry, node("outside")] };
  assert.equal(graphIssue(source), undefined);
  const copied = readGraphClipboard(graphClipboard(source.nodes, ["branch", "work", "retry"]));
  const result = pasteGraphNodes({ entry: null, nodes: [] }, copied);
  const [copiedStart, copiedWork, copiedRetry] = result.graph.nodes;
  assert.equal(copiedStart.next, copiedWork.id);
  assert.equal(copiedStart.failure, copiedRetry.id);
  assert.equal(copiedRetry.next, copiedStart.id);
  assert.equal(copiedRetry.failure, null);
  assert.equal(copiedRetry.maxVisits, 3);
  assert.equal(graphIssue(result.graph), undefined);
  assert.equal(linearGraphOrder(result.graph), undefined);
  assert.throws(() => moveGraphNode(result.graph, copiedStart.id, 1), /connections/);
  const anchored = pasteGraphNodes(linear(), copied, "a");
  assert.equal(anchored.graph.nodes[0].next, "b", "Pasting branches must not silently replace the anchor continuation.");
  assert.match(graphIssue(anchored.graph)!, /disconnected/);
});

test("delete handles inbound edges, removed cycles, and all-node deletion without dangling targets", () => {
  const graph: WorkflowGraph = { entry: "a", nodes: [node("a", "b"), node("b", "c"), node("c", "b"), node("remaining")] };
  graph.nodes[3].failure = "b";
  const removed = removeGraphNodes(graph, ["b", "c", "missing"]);
  assert.equal(removed.nodes[0].next, null);
  assert.equal(removed.nodes[1].failure, null);
  assert.ok(removed.nodes.every(item => !["b", "c"].includes(item.next ?? "") && !["b", "c"].includes(item.failure ?? "")));
  assert.equal(graph.nodes[0].next, "b");
  assert.equal(removeGraphNodes(graph, ["a", "b", "c"]).entry, null);
  assert.deepEqual(removeGraphNodes(graph, graph.nodes.map(item => item.id)), { entry: null, nodes: [] });
  assert.equal(moveGraphNode(linear(), "missing", 1).entry, "a");
  assert.deepEqual(linearGraphOrder({ entry: null, nodes: [] }), []);
});

test("copying a retry cycle keeps its selected start even when node storage order differs", () => {
  const branch = { ...node("branch", "work"), kind: "condition" as const, failure: "retry" };
  const work = node("work");
  const retry = { ...node("retry", "branch"), kind: "retry" as const, maxVisits: 3 };
  const graph: WorkflowGraph = { entry: branch.id, nodes: [work, retry, branch] };
  assert.equal(graphIssue(graph), undefined);
  const copied = readGraphClipboard(graphClipboard(graph.nodes, graph.nodes.map(item => item.id), graph.entry));
  assert.equal(copied[0].id, branch.id);
  assert.deepEqual(graph.nodes.map(item => item.id), ["work", "retry", "branch"], "Copy must not reorder source storage.");
  const pasted = pasteGraphNodes({ entry: null, nodes: [] }, copied).graph;
  assert.equal(pasted.nodes.find(item => item.id === pasted.entry)?.name, "branch copy");
  assert.equal(graphIssue(pasted), undefined);
  const withoutStart = readGraphClipboard(graphClipboard(graph.nodes, ["work", "retry"], graph.entry));
  assert.deepEqual(withoutStart.map(item => item.id), ["work", "retry"]);
});
