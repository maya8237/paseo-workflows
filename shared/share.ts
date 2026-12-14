import { z } from "zod";
import { agent, customNode, hook, skill, workflow, type Catalog, type Step, type Workflow } from "./builder";

const bundleSchema = z.object({
  format: z.literal("paseo-workflow-v1"), rootId: z.string(),
  workflows: z.array(workflow), agents: z.array(agent), skills: z.array(skill), hooks: z.array(hook),
  customNodes: z.array(customNode).default([]),
});

function stepsOf(item: Workflow): Step[] {
  return [...item.steps, ...(item.graph?.nodes.flatMap(node => [node.step, ...(node.steps ?? [])]) ?? [])];
}

export function exportWorkflow(catalog: Catalog, rootId: string): string {
  const workflows = new Map<string, Workflow>();
  const visit = (id: string) => {
    if (workflows.has(id)) return;
    const item = catalog.workflows.find(entry => entry.id === id);
    if (!item) throw new Error(`Called workflow ${id} is missing.`);
    workflows.set(id, item);
    for (const step of stepsOf(item)) {
      for (const target of [step.targetWorkflowId, ...Object.values(step.routes ?? {})]) if (target) visit(target);
    }
  };
  visit(rootId);
  const customIds = new Set([...workflows.values()].flatMap(item => item.graph?.nodes.map(node => node.customNodeId).filter(Boolean) ?? []));
  const customNodes = catalog.customNodes.filter(item => customIds.has(item.id));
  const steps = [...workflows.values()].flatMap(stepsOf).concat(customNodes.map(item => item.step));
  const agentIds = new Set(steps.map(step => step.agentId).filter((id): id is string => Boolean(id)));
  const agents = catalog.agents.filter(item => agentIds.has(item.id));
  const skillIds = new Set(agents.flatMap(item => item.skills));
  const hookIds = new Set(steps.flatMap(step => [step.before, step.after,
    ...(step.ifChecks ?? []).flatMap(check => [check.before, check.after])].flat()));
  return JSON.stringify({ format: "paseo-workflow-v1", rootId,
    workflows: [...workflows.values()], agents,
    skills: catalog.skills.filter(item => skillIds.has(item.id)),
    hooks: catalog.hooks.filter(item => hookIds.has(item.id)), customNodes,
  }, null, 2);
}

export function importWorkflow(catalog: Catalog, source: string): { catalog: Catalog; rootId: string } {
  const parsed = bundleSchema.safeParse(JSON.parse(source));
  if (!parsed.success) throw new Error("Paste a Paseo workflow bundle exported from Share workflow.");
  const bundle = parsed.data;
  if (!bundle.workflows.some(item => item.id === bundle.rootId)) throw new Error("The shared workflow is missing its root workflow.");
  const allocate = <T extends { id: string }>(items: T[], incoming: T[]) => {
    const used = new Set(items.map(item => item.id));
    const ids = new Map<string, string>();
    for (const item of incoming) {
      let candidate = item.id;
      if (used.has(candidate)) {
        let count = 1;
        do { candidate = `${item.id.slice(0, 68)}-copy-${count++}`; } while (used.has(candidate));
      }
      used.add(candidate);
      ids.set(item.id, candidate);
    }
    return ids;
  };
  const workflowIds = allocate(catalog.workflows, bundle.workflows);
  const agentIds = allocate(catalog.agents, bundle.agents);
  const skillIds = allocate(catalog.skills, bundle.skills);
  const hookIds = allocate(catalog.hooks, bundle.hooks);
  const customNodeIds = allocate(catalog.customNodes, bundle.customNodes);
  const stepFor = (step: Step): Step => ({ ...step,
    agentId: step.agentId ? agentIds.get(step.agentId) ?? step.agentId : step.agentId,
    targetWorkflowId: step.targetWorkflowId ? workflowIds.get(step.targetWorkflowId) ?? step.targetWorkflowId : step.targetWorkflowId,
    routes: step.routes ? Object.fromEntries(Object.entries(step.routes).map(([key, value]) =>
      [key, value ? workflowIds.get(value) ?? value : value])) : undefined,
    before: step.before.map(id => hookIds.get(id) ?? id), after: step.after.map(id => hookIds.get(id) ?? id),
    ifChecks: step.ifChecks?.map(check => ({ ...check, before: check.before.map(id => hookIds.get(id) ?? id),
      after: check.after.map(id => hookIds.get(id) ?? id) })),
  });
  const workflows = bundle.workflows.map(item => ({ ...item, id: workflowIds.get(item.id)!,
    name: item.id === bundle.rootId && workflowIds.get(item.id) !== item.id ? `${item.name.slice(0, 85)} copy` : item.name,
    projectId: undefined, hidden: false, customized: true,
    steps: item.steps.map(stepFor),
    graph: item.graph ? { ...item.graph, nodes: item.graph.nodes.map(node => ({ ...node,
      customNodeId: node.customNodeId ? customNodeIds.get(node.customNodeId) ?? node.customNodeId : undefined,
      step: stepFor(node.step), steps: node.steps?.map(stepFor),
    })) } : undefined,
  }));
  return { rootId: workflowIds.get(bundle.rootId)!, catalog: {
    ...catalog, workflows: [...catalog.workflows, ...workflows],
    agents: [...catalog.agents, ...bundle.agents.map(item => ({ ...item, id: agentIds.get(item.id)!,
      skills: item.skills.map(id => skillIds.get(id) ?? id), customized: true }))],
    skills: [...catalog.skills, ...bundle.skills.map(item => ({ ...item, id: skillIds.get(item.id)! }))],
    hooks: [...catalog.hooks, ...bundle.hooks.map(item => ({ ...item, id: hookIds.get(item.id)! }))],
    customNodes: [...catalog.customNodes, ...bundle.customNodes.map(item => ({ ...item,
      id: customNodeIds.get(item.id)!, step: { ...stepFor(item.step), stage: "custom" as const } }))],
  } };
}
