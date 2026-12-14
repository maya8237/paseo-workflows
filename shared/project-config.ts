import type { Catalog, Step, Workflow } from "./builder";

/** Values in this dictionary are ordinary task configuration, not secret storage. */
export function projectVariables(catalog: Catalog, projectId?: string) {
  return catalog.projectConfigs.find(item => item.projectId === projectId)?.variables ?? {};
}

function expand(text: string, variables: ReturnType<typeof projectVariables>) {
  return text.replace(/\{\{project\.([^{}]+)\}\}/g, (match, key: string) => {
    const value = variables[key];
    return value === undefined ? match : typeof value === "string" ? value : JSON.stringify(value);
  });
}

/** Apply saved project defaults without changing the shared library. */
export function catalogForProject(catalog: Catalog, projectId?: string): Catalog {
  const config = catalog.projectConfigs.find(item => item.projectId === projectId);
  if (!config) return catalog;
  const agents = new Map(config.agents.map(item => [item.id, item]));
  const skills = new Map(config.skills.map(item => [item.id, item]));
  const hooks = new Map(config.hooks.map(item => [item.id, item]));
  const customNodes = new Map(config.customNodes.map(item => [item.id, item]));
  const checks = new Map(config.checks.map(item => [`${item.workflowId}/${item.nodeId}`, item.commands]));
  const workflows = new Map(config.workflows.map(item => [item.id, item]));
  const commandFor = <T extends { executable: string; args: string[] }>(command: T): T => ({ ...command,
    executable: expand(command.executable, config.variables), args: command.args.map(arg => expand(arg, config.variables)),
  });
  const stepFor = (workflowId: string, nodeId: string, step: Step): Step => {
    const commands = checks.get(`${workflowId}/${nodeId}`);
    const configured = commands ? { ...step, commands } : step;
    return { ...configured,
      instructions: configured.instructions && expand(configured.instructions, config.variables),
      commands: configured.commands.map(commandFor),
      ifChecks: configured.ifChecks?.map(check => ({ ...check,
        instructions: check.instructions && expand(check.instructions, config.variables), command: commandFor(check.command),
      })),
    };
  };
  const workflowFor = (shared: Workflow): Workflow => {
    const workflow = workflows.get(shared.id) ?? shared;
    const applyLegacyChecks = !workflows.has(shared.id);
    const step = (nodeId: string, item: Step) => stepFor(workflow.id, applyLegacyChecks ? nodeId : "", item);
    return { ...workflow, ...(workflows.has(shared.id) ? { customized: true } : {}),
      steps: workflow.steps.map(item => step(item.stage, item)),
      ...(workflow.graph ? { graph: { ...workflow.graph, nodes: workflow.graph.nodes.map(node => ({ ...node,
        step: step(node.id, node.step),
        ...(node.steps ? { steps: node.steps.map(item => step(`${node.id}-${item.stage}`, item)) } : {}),
    })) } } : {}),
    };
  };
  return { ...catalog,
    agents: catalog.agents.map(agent => { const configured = { ...agent, ...agents.get(agent.id) };
      return { ...configured, instructions: expand(configured.instructions, config.variables) }; }),
    skills: catalog.skills.map(skill => { const configured = skills.get(skill.id) ?? skill;
      return { ...configured, instructions: expand(configured.instructions, config.variables) }; }),
    hooks: catalog.hooks.map(hook => { const configured = hooks.get(hook.id) ?? hook;
      return { ...configured, command: commandFor(configured.command) }; }),
    customNodes: catalog.customNodes.map(node => { const configured = customNodes.get(node.id) ?? node;
      return { ...configured, step: { ...configured.step,
        instructions: configured.step.instructions && expand(configured.step.instructions, config.variables),
        commands: configured.step.commands.map(commandFor),
      } }; }),
    workflows: catalog.workflows.map(workflowFor),
  };
}
