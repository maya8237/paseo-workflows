import type { Catalog, Step, Workflow } from "./builder";

/** Apply saved project defaults without changing the shared library. */
export function catalogForProject(catalog: Catalog, projectId?: string): Catalog {
  const config = catalog.projectConfigs.find(item => item.projectId === projectId);
  if (!config) return catalog;
  const agents = new Map(config.agents.map(item => [item.id, item]));
  const checks = new Map(config.checks.map(item => [`${item.workflowId}/${item.nodeId}`, item.commands]));
  const stepFor = (workflowId: string, nodeId: string, step: Step): Step => {
    const commands = checks.get(`${workflowId}/${nodeId}`);
    return commands ? { ...step, commands } : step;
  };
  const workflowFor = (workflow: Workflow): Workflow => ({ ...workflow,
    steps: workflow.steps.map(step => stepFor(workflow.id, step.stage, step)),
    ...(workflow.graph ? { graph: { ...workflow.graph, nodes: workflow.graph.nodes.map(node => ({ ...node,
      step: stepFor(workflow.id, node.id, node.step),
      ...(node.steps ? { steps: node.steps.map(step => stepFor(workflow.id, `${node.id}-${step.stage}`, step)) } : {}),
    })) } } : {}),
  });
  return { ...catalog,
    agents: catalog.agents.map(agent => ({ ...agent, ...agents.get(agent.id) })),
    workflows: catalog.workflows.map(workflowFor),
  };
}
