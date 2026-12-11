import { useState } from "react";
import { Text, View } from "react-native";
import { Icon } from "@getpaseo/plugin/client/ui";
import type { RunEvent, RunJob, Status } from "../shared/workflow";
import { Action, Section } from "./controls";
import { useWorkflowTheme } from "./theme";

export function elapsedTime(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

const jobLabels: Record<RunJob["phase"], { icon: string; label: string }> = {
  queued: { icon: "Clock", label: "Queued" },
  running: { icon: "Loader", label: "Running" },
  succeeded: { icon: "CircleCheck", label: "Passed" },
  failed: { icon: "CircleAlert", label: "Failed" },
  skipped: { icon: "SkipForward", label: "Skipped" },
  cancelled: { icon: "CircleMinus", label: "Cancelled" },
  blocked: { icon: "CirclePause", label: "Needs attention" },
};

export function RunJobs({ jobs }: { jobs: RunJob[] }) {
  const { styles, colors } = useWorkflowTheme();
  return <Section title="CI jobs">
    <View style={{ gap: 8 }}>
      {jobs.map(job => {
        const { icon, label } = jobLabels[job.phase];
        const color = job.phase === "failed" || job.phase === "blocked" ? colors.danger : colors.muted;
        return <View key={job.id} style={[styles.row, { flexWrap: "nowrap", justifyContent: "space-between" }]}>
          <Text style={[styles.body, { flex: 1 }]}>{job.name}</Text>
          <View style={[styles.row, { gap: 5 }]}>
            <Icon name={icon} size={14} color={color} />
            <Text style={[styles.muted, { color }]}>{label}</Text>
          </View>
        </View>;
      })}
    </View>
  </Section>;
}

const eventIcons: Record<RunEvent["kind"], string> = {
  step: "CircleDot", milestone: "ArrowRight", success: "CircleCheck", error: "CircleAlert", cancelled: "CircleMinus",
};

export function RunActivity({ run }: { run: Status }) {
  const { colors, styles } = useWorkflowTheme();
  const [expanded, setExpanded] = useState(false);
  const [details, setDetails] = useState(false);
  const events = [...run.events].reverse();
  return <>
    {events.length > 0 && <Section title="Timeline">
      <View style={{ gap: 10 }}>
        {(expanded ? events : events.slice(0, 8)).map((event, index) => {
          const color = event.kind === "error" ? colors.danger : colors.muted;
          const current = index === 0 && run.phase === "running" && event.kind === "step";
          return <View key={`${event.at}-${index}`} style={[styles.row, { flexWrap: "nowrap", alignItems: "flex-start" }]}>
            <Icon name={current ? "Loader" : eventIcons[event.kind]} size={15} color={color} />
            <View style={{ flex: 1, gap: 2 }}>
              <Text selectable={event.kind === "error"} style={[styles.body, current && { fontWeight: "700" },
                event.kind === "error" && { color }]}>{event.title}</Text>
              {event.workflow && event.workflow !== run.workflowName && <Text style={styles.muted}>{event.workflow}</Text>}
            </View>
            <Text style={styles.caption}>{elapsedTime(event.at - run.startedAt)}</Text>
          </View>;
        })}
      </View>
      {events.length > 8 && <View style={styles.row}>
        <Action label={expanded ? "Show recent steps" : "Show full timeline"} quiet
          icon={expanded ? "ChevronUp" : "ChevronDown"} onPress={() => setExpanded(value => !value)} />
      </View>}
    </Section>}
    <View style={styles.row}>
      <Action label={details ? "Hide technical details" : "Technical details"} icon="Terminal" active={details} quiet
        onPress={() => setDetails(value => !value)} />
    </View>
    {details && <Section title="Run diagnostics">
      <Text style={styles.muted} selectable>{run.target.directory}</Text>
      {run.checkout && run.checkout !== run.target.directory &&
        <Text style={styles.muted} selectable>{run.checkoutMode === "worktree" ? "Worktree" : "Checkout"} · {run.checkout}</Text>}
      {run.messages.map((message, index) => <Text selectable key={`${index}-${message}`} style={styles.muted}>{message}</Text>)}
    </Section>}
  </>;
}
