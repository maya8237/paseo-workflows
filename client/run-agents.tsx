import { useState } from "react";
import { Text, View } from "react-native";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { Agent, AgentConfig, Skill } from "../shared/builder";
import type { RunAgent } from "../shared/workflow";
import { AgentFields } from "./agent-fields";
import { Action, Section } from "./controls";
import { useWorkflowTheme } from "./theme";

const phases: Record<RunAgent["phase"], string> = {
  running: "Running", permission: "Needs response", input: "Needs reply", finished: "Finished", failed: "Failed", stopped: "Stopped",
};

const activeAgent = (agent: RunAgent) => agent.phase === "running" || agent.phase === "permission";

export function AgentChats({ agents, waitingForAgent, open }: {
  agents: RunAgent[]; waitingForAgent: boolean; open?: (id: string) => void;
}) {
  const { colors, styles } = useWorkflowTheme();
  const [showFinished, setShowFinished] = useState(false);
  const recent = [...agents].reverse();
  const paused = waitingForAgent ? recent.find(agent => agent.phase === "stopped" || agent.phase === "failed" || agent.phase === "input") : undefined;
  const active = recent.filter(activeAgent);
  const finished = recent.filter(agent => !activeAgent(agent) && agent !== paused);
  const card = (agent: RunAgent) => <View key={agent.id} style={[styles.row, {
    justifyContent: "space-between", borderWidth: 1, borderColor: activeAgent(agent) || agent === paused ? colors.accent : colors.border,
    backgroundColor: colors.background, borderRadius: 9, padding: 10, flexWrap: "nowrap",
  }]}>
    <View style={[styles.row, { gap: 10, flex: 1, flexWrap: "nowrap" }]}>
      <Icon name="Bot" size={16} color={agent.phase === "permission" ? colors.danger : colors.muted} />
      <View style={{ gap: 2, flexShrink: 1 }}>
        <Text style={[styles.body, { fontWeight: "700" }]}>{agent.name}</Text>
        <Text style={[styles.muted, agent.phase === "failed" && { color: colors.danger }]}>
          {agent.step} · {phases[agent.phase]}
        </Text>
        {agent.detail && <Text selectable style={styles.muted}>{agent.detail}</Text>}
      </View>
    </View>
    {open && <Action label={agent === paused ? "Continue in chat" : "Open chat"} icon="MessageSquare"
      primary={agent === paused || agent.phase === "permission"} onPress={() => open(agent.id)} />}
  </View>;
  return <Section title={active.some(agent => agent.phase === "permission") || paused
    ? "Agent needs attention" : active.length ? `Active agents · ${active.length}` : "Agent chats"}>
    {paused && card(paused)}
    {active.map(card)}
    {!active.length && finished.slice(0, 3).map(card)}
    {showFinished && (active.length ? finished : finished.slice(3)).map(card)}
    {finished.length > (active.length ? 0 : 3) && <View style={styles.row}>
      <Action label={showFinished ? "Hide earlier chats" : "Show earlier chats"} icon={showFinished ? "ChevronUp" : "ChevronDown"}
        quiet onPress={() => setShowFinished(value => !value)} />
    </View>}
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
