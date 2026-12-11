import { useState } from "react";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Platform, Pressable, ScrollView, StyleSheet, Text, View, type ViewStyle } from "react-native";
import { agentStages, commandStages, stageLabel, type Agent, type Stage, type Step, type Workflow } from "../shared/builder";
import { useWorkflowTheme } from "./theme";

export const stepIcons: Record<Stage, string> = {
  plan: "ListChecks", implement: "CodeXml", check: "Terminal", review: "ShieldCheck",
  fix: "Wrench", final: "ClipboardCheck", branch: "GitBranch", commit: "GitCommitHorizontal",
  push: "Upload", mergeRequest: "GitPullRequest", watch: "Activity", call: "Workflow",
};

const cardWidth = 104;
const cardHeight = 78;
type Point = [x: number, y: number];
type Placed = { step: Step; x: number; y: number };

function Edge({ points, color, arrow = true }: { points: Point[]; color?: string; arrow?: boolean }) {
  const { colors } = useWorkflowTheme();
  const ink = color ?? colors.wire;
  const [endX, endY] = points[points.length - 1];
  const [prevX, prevY] = points[points.length - 2];
  const angle = prevX < endX ? 45 : prevY < endY ? 135 : prevX > endX ? 225 : 315;
  return <View pointerEvents="none" style={StyleSheet.absoluteFill}>
    {points.slice(1).map(([x, y], index) => {
      const [fromX, fromY] = points[index];
      return <View key={index} style={{ position: "absolute", left: Math.min(x, fromX), top: Math.min(y, fromY),
        width: Math.max(Math.abs(x - fromX), 1.5), height: Math.max(Math.abs(y - fromY), 1.5),
        backgroundColor: ink }} />;
    })}
    {arrow && <View style={{ position: "absolute", left: endX - 4, top: endY - 3, width: 7, height: 7,
      borderTopWidth: 1.5, borderRightWidth: 1.5, borderColor: ink, transform: [{ rotate: `${angle}deg` }] }} />}
  </View>;
}

function LaneLabel({ text, x, y, conditional }: { text: string; x: number; y: number; conditional?: boolean }) {
  const { colors, styles } = useWorkflowTheme();
  return <View style={[styles.row, { position: "absolute", left: x, top: y, gap: 6,
    paddingHorizontal: 7, paddingVertical: 4, borderRadius: 5,
    backgroundColor: conditional ? colors.accentSoft : colors.field }]}>
    {conditional && <Icon name="RotateCcw" color={colors.muted} size={12} />}
    <Text style={[styles.caption, { color: conditional ? colors.accentText : colors.muted }]}>{text}</Text>
  </View>;
}

function Node({ placed, kind, agent, callTarget, selected, running, inactive, open }: {
  placed: Placed; kind: Workflow["kind"]; agent?: Agent; callTarget?: Workflow;
  selected: boolean; running: boolean; inactive: boolean; open: (stage: Stage) => void;
}) {
  const { colors, focus } = useWorkflowTheme();
  const { step, x, y } = placed;
  const stage = step.stage;
  const enabled = step.enabled && !inactive;
  const color = running || selected ? colors.accent : colors.border;
  const requestName = kind === "github" ? "PR" : kind === "gitlab" ? "MR" : "PR/MR";
  const name = stage === "mergeRequest" ? `Open ${requestName}` : stage === "branch" ? "Branch" : stageLabel(stage, kind);
  const ifCount = stage === "implement" ? step.ifChecks?.length ?? 0 : 0;
  const ciName = kind === "github" ? "GitHub Actions" : kind === "gitlab" ? "GitLab CI" : "Remote CI";
  const detail = running ? "Running" : !enabled ? "Off" : stage === "call" ? callTarget?.name ?? "Choose workflow"
    : agentStages.has(stage) ? agent?.name ?? "Paseo agent"
    : commandStages.has(stage) ? `${step.commands.length} ${step.commands.length === 1 ? "command" : "commands"}`
      : stage === "branch" ? "From default" : stage === "mergeRequest" ? "Open or reuse" : stage === "watch" ? ciName : "Git";

  return <Pressable accessibilityRole="button" accessibilityLabel={stageLabel(stage, kind)}
    accessibilityHint={ifCount ? `${ifCount} If ${ifCount === 1 ? "check" : "checks"}` : undefined}
    accessibilityState={{ selected }} onPress={() => open(stage)}
    style={({ pressed }) => [focus, {
      position: "absolute", left: x - cardWidth / 2, top: y, width: cardWidth, height: cardHeight,
      borderColor: color, borderWidth: selected || running ? 2 : 1,
      borderRadius: 10, paddingHorizontal: 9, paddingVertical: 7, gap: 2,
      backgroundColor: pressed || selected || running ? colors.accentSoft : enabled ? colors.panel : colors.field,
      boxShadow: selected ? `0 0 0 3px ${colors.halo}` : undefined,
    }]}>
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 2 }}>
      <View style={{ width: 24, height: 24, borderRadius: 6, alignItems: "center", justifyContent: "center",
        backgroundColor: enabled ? colors.accentSoft : colors.field }}>
        <Icon name={stepIcons[stage]} size={15} color={enabled && (selected || running) ? colors.accent : colors.muted} />
      </View>
      {ifCount > 0 && <Text style={{ color: colors.muted, fontSize: 10 }}>{ifCount === 1 ? "If" : `If ×${ifCount}`}</Text>}
    </View>
    <Text numberOfLines={1} style={{ color: enabled ? colors.text : colors.muted, fontSize: 12, fontWeight: "700" }}>{name}</Text>
    <Text numberOfLines={1} style={{ color: running ? colors.accentText : colors.muted, fontSize: 10.5 }}>{detail}</Text>
    {[-4, cardWidth - 6].map(left => <View key={left} pointerEvents="none"
      style={{ position: "absolute", left, top: cardHeight / 2 - 4, width: 7, height: 7, borderRadius: 5,
        backgroundColor: colors.panel, borderWidth: 1.5, borderColor: selected || running ? colors.accent : colors.wire }} />)}
  </Pressable>;
}

function RowEdges({ row }: { row: Placed[] }) {
  const { colors } = useWorkflowTheme();
  return <>{row.slice(1).map((target, index) => {
    const source = row[index];
    const y = source.y + cardHeight / 2;
    return <Edge key={target.step.stage} color={source.step.enabled && target.step.enabled ? colors.wire : colors.bypass}
      points={[[source.x + cardWidth / 2, y], [target.x - cardWidth / 2 - 5, y]]} />;
  })}</>;
}

const verificationStages: Stage[] = ["check", "review", "final"];
const deliveryStages: Stage[] = ["commit", "push", "mergeRequest", "watch", "call"];

export function WorkflowCanvas({ steps, kind, agents, callTarget, selected, activeStep, open }: {
  steps: Step[]; kind: Workflow["kind"]; agents: Agent[]; callTarget?: Workflow; selected?: Stage; activeStep?: string;
  open: (stage: Stage) => void;
}) {
  const { colors, styles } = useWorkflowTheme();
  const [viewport, setViewport] = useState(0);
  const dots = Platform.select({ web: {
    backgroundImage: `radial-gradient(circle, ${colors.dots} 0.8px, transparent 1px)`, backgroundSize: "18px 18px",
  } as ViewStyle });
  const width = Math.max(766, Math.floor(viewport));
  const inset = 78;
  const spacing = Math.min(158, (width - inset * 2) / 5);
  const first = (width - spacing * 5) / 2;
  const place = (step: Step, column: number, y: number): Placed => ({ step, x: first + column * spacing, y });
  const defaultFlow = kind === "default";
  const hasVerification = steps.some(step => step.stage !== "fix" && !deliveryStages.includes(step.stage));
  const deliveryOnly = defaultFlow && !hasVerification;
  const hasDeliveryActions = !defaultFlow && steps.some(step => step.stage !== "call" && step.stage !== "fix");
  const main = steps.filter(step => step.stage !== "fix" && !(hasDeliveryActions && step.stage === "call") &&
    (!defaultFlow || deliveryOnly || !deliveryStages.includes(step.stage))).map((step, index) => place(step, index, 64));
  const fixes = steps.find(step => step.stage === "fix");
  const watch = main.find(item => item.step.stage === "watch");
  const commit = main.find(item => item.step.stage === "commit");
  const review = main.find(item => item.step.stage === "review");
  const checks = defaultFlow ? main.filter(item => verificationStages.includes(item.step.stage)) : [];
  const returnTo = checks.find(item => item.step.enabled) ?? checks[0];
  const failures = checks.some(item => item.step.enabled) ? checks.filter(item => item.step.enabled) : checks;
  const fixY = 216;
  const fix = fixes ? place(fixes, defaultFlow ? 3 : 4, fixY) : undefined;
  const beforeFix = !defaultFlow && fix && review ? place(review.step, 3, fixY) : undefined;
  const deliveryY = fix ? 369 : 224;
  const delivery = defaultFlow && !deliveryOnly ? steps.filter(step => deliveryStages.includes(step.stage))
    .map((step, index) => place(step, index, deliveryY)) : [];
  const last = main[main.length - 1];
  const entry = delivery[0];
  const call = hasDeliveryActions ? steps.find(step => step.stage === "call") : undefined;
  const success = call ? place(call, main.length - 1, fix ? 375 : 220) : undefined;
  const canRepair = Boolean(fix?.step.enabled && (defaultFlow ? returnTo : watch && commit));
  const repairColor = canRepair ? colors.wire : colors.bypass;
  const failureY = 174;
  const height = success ? success.y + 111 : entry ? deliveryY + 111 : fix ? 366 : 240;

  return (
    <ScrollView horizontal onLayout={event => setViewport(event.nativeEvent.layout.width)}
      style={{ backgroundColor: colors.canvas }} showsHorizontalScrollIndicator>
      <View style={[{ width, height, backgroundColor: colors.canvas }, dots]} accessibilityLabel="Workflow diagram">
        {main.length > 0 && <LaneLabel text={defaultFlow ? (deliveryOnly ? "DELIVERY" : "VERIFICATION") : kind === "github" ? "PULL REQUEST" : "MERGE REQUEST"}
          x={first - cardWidth / 2} y={23} />}
        {main.length === 0 && !fix && <Text style={[styles.body, { margin: 24 }]}>Add a step to start this workflow.</Text>}
        <RowEdges row={main} />
        <RowEdges row={delivery} />
        {success && <>
          <Edge color={success.step.enabled && callTarget?.enabled ? colors.wire : colors.bypass} points={[
            [last.x + cardWidth / 2, last.y + cardHeight / 2],
            [last.x + cardWidth / 2 + 15, last.y + cardHeight / 2],
            [last.x + cardWidth / 2 + 15, success.y - 17],
            [success.x, success.y - 17], [success.x, success.y - 5],
          ]} />
          <LaneLabel text="ON SUCCESS" x={success.x - cardWidth / 2} y={success.y + cardHeight + 5} />
        </>}
        {entry && last && <>
          <Edge color={colors.wire} points={[
            [last.x + cardWidth / 2, last.y + cardHeight / 2],
            [last.x + cardWidth / 2 + 15, last.y + cardHeight / 2],
            [last.x + cardWidth / 2 + 15, deliveryY - 48],
            [entry.x - cardWidth / 2 - 13, deliveryY - 48],
            [entry.x - cardWidth / 2 - 13, deliveryY + cardHeight / 2],
            [entry.x - cardWidth / 2 - 5, deliveryY + cardHeight / 2],
          ]} />
          <LaneLabel text="AFTER VERIFICATION" x={entry.x - cardWidth / 2} y={deliveryY - 32} />
        </>}
        {fix && <>
          {defaultFlow && returnTo && <>
            {failures.map(item => <Edge key={item.step.stage} color={repairColor} arrow={false}
              points={[[item.x, item.y + cardHeight], [item.x, failureY]]} />)}
            <Edge color={repairColor} arrow={false} points={[
              [Math.min(fix.x, failures[0].x), failureY], [Math.max(fix.x, failures[failures.length - 1].x), failureY],
            ]} />
            <Edge color={repairColor} points={[[fix.x, failureY], [fix.x, fix.y - 5]]} />
            <Edge color={repairColor} points={[
              [fix.x - cardWidth / 2, fixY + cardHeight / 2],
              [returnTo.x - cardWidth / 2 - 11, fixY + cardHeight / 2],
              [returnTo.x - cardWidth / 2 - 11, returnTo.y + cardHeight / 2 - 1],
            ]} />
          </>}
          {!defaultFlow && watch && <Edge color={repairColor} points={[
            [watch.x, watch.y + cardHeight], [watch.x, 174],
            [(beforeFix ?? fix).x, 174], [(beforeFix ?? fix).x, fixY - 5],
          ]} />}
          {!defaultFlow && commit && watch && <Edge color={repairColor} points={[
            [fix.x, fixY + cardHeight], [fix.x, 327], [commit.x, 327], [commit.x, commit.y + cardHeight + 5],
          ]} />}
          {beforeFix && <Edge color={repairColor} points={[
            [beforeFix.x + cardWidth / 2, fixY + cardHeight / 2], [fix.x - cardWidth / 2 - 5, fixY + cardHeight / 2],
          ]} />}
          <LaneLabel text={defaultFlow ? "ON VERIFICATION FAILURE" : "ON CI FAILURE"}
            x={first - cardWidth / 2} y={193} conditional={canRepair} />
          {defaultFlow && returnTo && <Text style={[diagram.note, { left: returnTo.x - cardWidth / 2, top: 270, backgroundColor: colors.canvas, color: canRepair ? colors.accentText : colors.muted }]}>Retry verification</Text>}
          {!defaultFlow && commit && watch && <Text style={[diagram.note, { left: commit.x + 9, top: 334, backgroundColor: colors.canvas, color: canRepair ? colors.accentText : colors.muted }]}>Commit, push and watch again</Text>}
        </>}
        {[...main, ...delivery, ...(fix ? [fix] : []), ...(beforeFix ? [beforeFix] : []), ...(success ? [success] : [])].map(item =>
          <Node key={`${item.step.stage}-${item.y}`} placed={item} kind={kind}
            agent={agents.find(agent => agent.id === item.step.agentId)} callTarget={callTarget} selected={selected === item.step.stage}
            running={(item !== beforeFix || canRepair) && activeStep === stageLabel(item.step.stage, kind)}
            inactive={(item === beforeFix && !canRepair) || (item.step.stage === "call" && callTarget?.enabled === false)} open={open} />)}
      </View>
    </ScrollView>
  );
}

const diagram = StyleSheet.create({
  note: { position: "absolute", paddingHorizontal: 4, fontSize: 11 },
});
