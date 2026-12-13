import { useEffect, useState } from "react";
import { Linking, Pressable, Text, View } from "react-native";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon } from "@getpaseo/plugin/client/ui";
import { approvePush, isActiveRun, isPausedRun, read, requestVerdict, resume, start, stop, type RunFeed, type RunInput, type RunSummary, type Status } from "../shared/workflow";
import { AgentChats } from "./run-agents";
import { elapsedTime, RunActivity, RunJobs } from "./run-activity";
import { Action, Section } from "./controls";
import { useWorkflowTheme } from "./theme";

const phases = {
  running: { label: "Running", icon: "Loader" },
  approval: { label: "Needs approval", icon: "ShieldCheck" },
  agent_input: { label: "Needs reply", icon: "MessageSquare" },
  agent_stopped: { label: "Agent stopped", icon: "CirclePause" },
  agent_failed: { label: "Agent failed", icon: "CircleAlert" },
  stopping: { label: "Stopping", icon: "CirclePause" },
  succeeded: { label: "Succeeded", icon: "CircleCheck" },
  failed: { label: "Failed", icon: "CircleAlert" },
  cancelled: { label: "Cancelled", icon: "CircleMinus" },
} satisfies Record<Status["phase"], { label: string; icon: string }>;

const runTime = { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" } satisfies Intl.DateTimeFormatOptions;

function Phase({ run }: { run: RunSummary }) {
  const { colors, styles } = useWorkflowTheme();
  const phase = phases[run.phase];
  const color = run.phase === "failed" || run.phase === "agent_failed" ? colors.danger : colors.text;
  return <View style={[styles.row, { gap: 5 }]}>
    <Icon name={phase.icon} size={14} color={color} />
    <Text style={[styles.caption, { color }]}>{phase.label}</Text>
  </View>;
}

function RunList({ runs, selected, choose }: {
  runs: RunSummary[]; selected?: string; choose: (id: string) => void;
}) {
  const { colors, styles, focus } = useWorkflowTheme();
  const groups = [
    { title: "Active", items: runs.filter(isActiveRun) },
    { title: "History", items: runs.filter(run => !isActiveRun(run)) },
  ];
  return <View style={styles.stack}>
    {groups.filter(group => group.items.length).map(group => <View key={group.title} style={{ gap: 7 }}>
      <Text style={[styles.caption, { paddingHorizontal: 3 }]}>{group.title}</Text>
      {group.items.map(run => <Pressable key={run.id} accessibilityRole="button"
        accessibilityLabel={`${run.title || run.workflowName} · ${phases[run.phase].label}`}
        accessibilityState={{ selected: run.id === selected }}
        onPress={() => choose(run.id)} style={({ pressed }) => [focus, {
          padding: 12, gap: 6, borderWidth: 1, borderRadius: 10,
          borderColor: run.id === selected ? colors.accent : colors.border,
          backgroundColor: run.id === selected || pressed ? colors.accentSoft : colors.panel,
        }]}>
        <Text style={[styles.body, { fontWeight: "700" }]} numberOfLines={2}>{run.title || run.workflowName}</Text>
        <View style={[styles.row, { gap: 5 }]}>
          <Icon name={run.target.kind === "directory" ? "Folder" : "FolderGit2"} size={13} color={colors.muted} />
          <Text style={[styles.muted, { flex: 1 }]} numberOfLines={1}>{run.target.label}</Text>
        </View>
        <View style={[styles.row, { justifyContent: "space-between" }]}>
          <Phase run={run} />
          <Text style={styles.muted}>{new Date(run.startedAt).toLocaleString(undefined, runTime)}</Text>
        </View>
        {isActiveRun(run) && run.step && <Text style={styles.muted} numberOfLines={1}>{run.step}</Text>}
      </Pressable>)}
    </View>)}
  </View>;
}

export function Runs({ runId, choose, openAgent, newRun, rerun, wide }: {
  runId?: string; choose: (id: string) => void; openAgent?: (id: string) => void; newRun: () => void; rerun: (input: RunInput) => void; wide: boolean;
}) {
  const { colors, styles } = useWorkflowTheme();
  const readRuns = useRpc(read);
  const stopRun = useRpc(stop);
  const resumeRun = useRpc(resume);
  const startRun = useRpc(start);
  const approve = useRpc(approvePush);
  const requestReview = useRpc(requestVerdict);
  const [feed, setFeed] = useState<RunFeed | null>(null);
  const [error, setError] = useState("");
  const [stopping, setStopping] = useState(false);
  const [rerunning, setRerunning] = useState(false);
  const [verdictRequested, setVerdictRequested] = useState(false);
  const [refreshKey, refresh] = useState(0);
  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const next = await readRuns({ runId });
        if (!disposed) {
          setFeed(next);
          if (next.selected && next.selected.id !== runId) choose(next.selected.id);
          setError("");
        }
      } catch (problem) {
        if (!disposed) setError(String(problem));
      } finally {
        if (!disposed) timer = setTimeout(poll, 2000);
      }
    };
    void poll();
    return () => { disposed = true; clearTimeout(timer); };
  }, [readRuns, runId, refreshKey, choose]);

  const run = feed?.selected;
  useEffect(() => { if (run?.phase !== "agent_input") setVerdictRequested(false); }, [run?.id, run?.phase]);
  const updateSelected = async (action: "stop" | "resume") => {
    if (!run || stopping) return;
    setStopping(true);
    try {
      await (action === "stop" ? stopRun : resumeRun)({ runId: run.id });
      refresh(key => key + 1);
    } catch (problem) {
      setError(String(problem));
    } finally {
      setStopping(false);
    }
  };
  const approveSelected = async () => {
    if (!run || stopping) return;
    setStopping(true);
    try {
      if (!run.approvalGateId) throw new Error("The approval request has changed. Refresh the run.");
      await approve({ runId: run.id, gateId: run.approvalGateId }); refresh(key => key + 1);
    }
    catch (problem) { setError(String(problem)); }
    finally { setStopping(false); }
  };
  const rerunSame = async () => {
    if (!run?.rerunInput || rerunning) return;
    setRerunning(true);
    setError("");
    try {
      const next = await startRun(run.rerunInput);
      choose(next.id);
      refresh(key => key + 1);
    } catch (problem) {
      setError(String(problem));
    } finally {
      setRerunning(false);
    }
  };
  const link = (url: string) => {
    if (/^https:\/\//i.test(url)) void Linking.openURL(url).catch(problem => setError(String(problem)));
  };
  return <View style={styles.stack}>
    {error && <Text accessibilityLiveRegion="polite" style={[styles.body, { color: colors.danger }]}>{error}</Text>}
    {!feed && !error && <Text style={styles.muted}>Loading runs…</Text>}
    {feed && !feed.runs.length && <Section title="No runs yet">
      <Text style={styles.body}>Choose a workflow and run it in a Paseo project or a directory.</Text>
      <View style={styles.row}><Action label="Start a run" icon="Play" primary onPress={newRun} /></View>
    </Section>}
    {feed && feed.runs.length > 0 && <View style={wide ? styles.split : styles.stack}>
      <View style={wide ? { width: 258 } : undefined}>
        <RunList runs={feed.runs} selected={runId} choose={choose} />
      </View>
      {run && run.id === runId && <View style={[styles.stack, wide && { flex: 1, minWidth: 0 }]}>
        <Section title={run.title || run.workflowName}>
          <View style={[styles.row, { justifyContent: "space-between" }]}>
            <Phase run={run} />
            <Text style={styles.muted}>{elapsedTime((run.finishedAt ?? Date.now()) - run.startedAt)} · {new Date(run.startedAt).toLocaleString(undefined, { ...runTime, year: "numeric" })}</Text>
          </View>
          {run.title && run.title !== run.workflowName && <Text style={styles.body}>{run.workflowName}</Text>}
          <View style={styles.row}>
            <Icon name="Folder" color={colors.muted} size={14} />
            <Text style={styles.muted}>{run.target.label}</Text>
          </View>
          {run.step && isActiveRun(run) && <Text style={styles.body}>{run.step}</Text>}
          {isPausedRun(run) && <Text style={styles.muted}>Send a new message in the agent’s chat to continue this run.</Text>}
          {run.phase === "approval" && <Text style={styles.body}>Commit {run.approvalCommit?.slice(0, 12)} on {run.approvalBranch ?? "the current branch"} is waiting for your approval before push. Review the checkout, then approve or stop the run.</Text>}
          <View style={styles.row}>
            {run.mergeRequestUrl && <Action label={/^https:\/\/github\.com\//i.test(run.mergeRequestUrl) ? "Open pull request" : "Open merge request"}
              icon="GitPullRequest" onPress={() => link(run.mergeRequestUrl!)} />}
            {run.pipelineUrl && <Action label="Open CI run" icon="ExternalLink" onPress={() => link(run.pipelineUrl!)} />}
            {run.rerunInput && <Action label={rerunning ? "Starting rerun…" : "Rerun with same inputs"}
              icon="RotateCcw" disabled={rerunning} onPress={() => void rerunSame()} />}
            {run.rerunInput && <Action label="Rerun with changes" icon="Pencil" disabled={rerunning}
              onPress={() => rerun(run.rerunInput!)} />}
            {isActiveRun(run) && <Action label="Stop run" icon="Square" disabled={stopping || run.phase === "stopping"}
              onPress={() => void updateSelected("stop")} />}
            {run.phase === "approval" && <Action label="Approve push" icon="ShieldCheck" primary disabled={stopping}
              onPress={() => void approveSelected()} />}
            {run.phase === "agent_input" && <Action label={verdictRequested ? "Verdict requested…" : "Request verdict"}
              icon="MessageSquare" primary disabled={stopping || verdictRequested}
              onPress={() => { setStopping(true); setVerdictRequested(true); void requestReview({ runId: run.id })
                .then(() => refresh(key => key + 1), problem => { setVerdictRequested(false); setError(String(problem)); })
                .finally(() => setStopping(false)); }} />}
            {run.phase === "cancelled" && run.canResume && <Action label="Resume run" icon="Play" primary disabled={stopping}
              onPress={() => void updateSelected("resume")} />}
          </View>
        </Section>
        {run.agents.length > 0 && <AgentChats key={run.id} agents={run.agents} waitingForAgent={isPausedRun(run)} open={openAgent} />}
        {run.jobs.length > 0 && <RunJobs jobs={run.jobs} />}
        <RunActivity key={run.id} run={run} />
      </View>}
    </View>}
  </View>;
}
