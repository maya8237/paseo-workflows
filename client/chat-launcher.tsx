import { useEffect } from "react";
import { useAgent, useAgents, type PluginClientContext } from "@getpaseo/plugin/client";

type AgentRef = { kind: "agent"; key: string; hostId: string; id: string };

const registered = new Map<string, { count: number; remove: () => void }>();
let launchId = 0;

export function openWorkflowFromChat(client: Pick<PluginClientContext, "composers" | "workspaceLayout">,
  workspaceId: string, agentId: string) {
  const objective = client.composers({ agentId })[0]?.prompt ?? "";
  client.workspaceLayout(workspaceId).open({ panelId: "workflows", params: { newRun: "1", objective, launchId: ++launchId } });
}

function AgentWorkflowPill({ agent, client }: { agent: AgentRef; client: PluginClientContext }) {
  const workspaceId = useAgent(agent, snapshot => snapshot.workspaceId);
  useEffect(() => {
    if (!workspaceId) return;
    const key = agent.key;
    let current = registered.get(key);
    if (!current) {
      const registration = client.addComposerPill({
        id: "run-with-workflow-pill", agentId: agent.id, workspaceId,
        button: {
          title: "Run with workflow", icon: "Workflow",
          behavior: { kind: "action", onPress: () => openWorkflowFromChat(client, workspaceId, agent.id) },
        },
      });
      current = { count: 0, remove: () => registration.remove() };
      registered.set(key, current);
    }
    current.count++;
    return () => {
      const entry = registered.get(key);
      if (!entry || --entry.count > 0) return;
      entry.remove();
      registered.delete(key);
    };
  }, [agent.id, agent.key, client, workspaceId]);
  return null;
}

export function ChatWorkflowLauncher({ hostId, client }: { hostId: string; client: PluginClientContext }) {
  const agents = useAgents({ hosts: [hostId], where: agent => !agent.background });
  return <>{agents.map(agent => <AgentWorkflowPill key={agent.key} agent={agent} client={client} />)}</>;
}
