import { useState } from "react";
import { Text, View } from "react-native";
import type { Agent, AgentConfig, Skill } from "../shared/builder";
import type { RunAgent } from "../shared/workflow";
import { AgentFields } from "./agent-fields";
import { Action, Section } from "./controls";
import { useWorkflowTheme } from "./theme";

const phases: Record<RunAgent["phase"], string> = {
  running: "Running", permission: "Needs approval", finished: "Finished", failed: "Failed", stopped: "Stopped",
};

export function AgentChats({ agents, open }: { agents: RunAgent[]; open?: (id: string) => void }) {
  const { colors, styles } = useWorkflowTheme();
  return <Section title="Agent chats">
    {[...agents].reverse().map(agent => <View key={agent.id} style={[styles.row, {
      justifyContent: "space-between", borderTopWidth: 1, borderColor: colors.border, paddingTop: 9,
    }]}>
      <View style={{ gap: 3, flexShrink: 1 }}>
        <Text style={styles.body}>{agent.name} · {agent.step}</Text>
        <Text style={[styles.muted, agent.phase === "permission" && { color: colors.danger }]}>
          {phases[agent.phase]}
        </Text>
      </View>
      {open && <Action label="Open chat" icon="MessageSquare" onPress={() => open(agent.id)} />}
    </View>)}
  </Section>;
}

export function AgentOverrides({ agents, skills, overrides, change, cwd }: {
  agents: Agent[]; skills: Skill[]; overrides: AgentConfig[]; change: (config: AgentConfig[]) => void; cwd?: string;
}) {
  const { styles } = useWorkflowTheme();
  const [selected, select] = useState("");
  const agent = agents.find(item => item.id === selected);
  const override = overrides.find(config => config.id === selected);
  return <Section title="Customize agents for this run">
    <Text style={styles.muted}>Changes here apply to the next run only.</Text>
    <View style={styles.row}>
      {agents.map(item => <Action key={item.id} label={overrides.some(config => config.id === item.id)
        ? `${item.name} · Customized` : item.name} active={item.id === selected}
        onPress={() => select(item.id === selected ? "" : item.id)} />)}
    </View>
    {agent && <>
      <AgentFields key={agent.id} value={override ?? agent} skills={skills} cwd={cwd}
        edit={config => change([...overrides.filter(item => item.id !== config.id), config])} />
      {override && <View style={styles.row}>
        <Action label="Restore library settings" icon="RotateCcw" quiet
          onPress={() => change(overrides.filter(item => item.id !== selected))} />
      </View>}
    </>}
  </Section>;
}
