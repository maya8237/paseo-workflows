import { useState } from "react";
import { Icon } from "@getpaseo/plugin/client/ui";
import { Platform, Pressable, ScrollView, StyleSheet, Text, View, type ViewStyle } from "react-native";
import { agentStages, commandStages, stageLabel, type Agent, type Stage, type Step, type Workflow } from "../shared/builder";
import { useWorkflowTheme } from "./theme";

export const stepIcons: Record<Stage, string> = {
  fetch: "Download", plan: "ListChecks", implement: "CodeXml", check: "Terminal", review: "ShieldCheck",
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
  const angle = Math.atan2(endY - prevY, endX - prevX);
  const directionX = Math.cos(angle);
  const directionY = Math.sin(angle);
  const markerLength = 8;
  const markerHalfWidth = 3.5;
  const tipGap = 0;
  const tipX = endX - tipGap * directionX;
  const tipY = endY - tipGap * directionY;
  const baseX = tipX - markerLength * directionX;
  const baseY = tipY - markerLength * directionY;
  const bypass = color === colors.bypass;
  const opacity = bypass ? 0.8 : 1;
  const line = (x1: number, y1: number, x2: number, y2: number, key: string, width = 2) => {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const length = Math.hypot(dx, dy);
    return <View key={key} style={{ position: "absolute", left: (x1 + x2 - length) / 2,
      top: (y1 + y2 - width) / 2, width: length, height: width, borderRadius: width / 2,
      backgroundColor: ink, opacity, transform: [{ rotate: `${Math.atan2(dy, dx)}rad` }] }} />;
  };
  const segment = (x1: number, y1: number, x2: number, y2: number, key: string) => {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const length = Math.hypot(dx, dy);
    if (!bypass) return line(x1, y1, x2, y2, key);
    const angle = Math.atan2(dy, dx);
    const dashes = [];
    for (let offset = 0, index = 0; offset < length; offset += 8, index += 1) {
      const finish = Math.min(offset + 4, length);
      dashes.push(line(x1 + Math.cos(angle) * offset, y1 + Math.sin(angle) * offset,
        x1 + Math.cos(angle) * finish, y1 + Math.sin(angle) * finish, `${key}-${index}`));
    }
    return dashes;
  };
  return <View pointerEvents="none" style={[StyleSheet.absoluteFill, arrow ? { zIndex: 1, elevation: 1 } : undefined]}>
    {points.slice(1).map(([x, y], index) => {
      const [fromX, fromY] = points[index];
      const isTerminal = index === points.length - 2;
      const toX = arrow && isTerminal ? baseX : x;
      const toY = arrow && isTerminal ? baseY : y;
      return <View key={`path-${index}`}>{segment(fromX, fromY, toX, toY, `segment-${index}`)}</View>;
    })}
    {points.slice(1, -1).map(([x, y], index) => <View key={`elbow-${index}`} style={{ position: "absolute",
      left: x - 1, top: y - 1, width: 2, height: 2, borderRadius: 1, backgroundColor: ink, opacity }} />)}
    {arrow && <View pointerEvents="none" style={{ position: "absolute",
      left: tipX - markerLength / 2 * directionX - markerLength / 2,
      top: tipY - markerLength / 2 * directionY - markerHalfWidth,
      width: 0, height: 0, borderLeftWidth: markerLength, borderTopWidth: markerHalfWidth,
      borderBottomWidth: markerHalfWidth, borderLeftColor: ink, borderTopColor: "transparent",
      borderBottomColor: "transparent", transform: [{ rotate: `${angle}rad` }] }} />}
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
  const routeCount = step.routes ? Object.values(step.routes).filter(Boolean).length : 0;
  const accessibilityHints = [
    ifCount ? `${ifCount} If ${ifCount === 1 ? "check" : "checks"}` : undefined,
    routeCount ? `Routes: ${Object.entries(step.routes ?? {}).filter(([, target]) => target).map(([route]) => route).join(", ")}` : undefined,
  ].filter(Boolean);
  const detail = running ? "Running" : !enabled ? "Off" : stage === "call"
    ? routeCount ? `Switch · ${routeCount} routes` : callTarget?.name ?? "Choose workflow"
    : agentStages.has(stage) ? agent?.name ?? "Paseo agent"
    : commandStages.has(stage) ? `${step.commands.length} ${step.commands.length === 1 ? "command" : "commands"}`
      : stage === "branch" ? "From default" : stage === "mergeRequest" ? "Open or reuse" : stage === "watch" ? ciName : "Git";

  return <Pressable accessibilityRole="button"
    accessibilityLabel={stage === "call" && routeCount ? `Switch workflow, ${routeCount} routes` : stageLabel(stage, kind)}
    accessibilityHint={accessibilityHints.length ? accessibilityHints.join(". ") : undefined}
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
  </Pressable>;
}

function RowEdges({ row }: { row: Placed[] }) {
  const { colors } = useWorkflowTheme();
  return <>{row.slice(1).map((target, index) => {
    const source = row[index];
    const y = source.y + cardHeight / 2;
    return <Edge key={target.step.stage} color={source.step.enabled && target.step.enabled ? colors.wire : colors.bypass}
      points={[[source.x + cardWidth / 2, y], [target.x - cardWidth / 2, y]]} />;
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
  const defaultFlow = kind === "default";
  const hasVerification = steps.some(step => step.stage !== "fix" && !deliveryStages.includes(step.stage));
  const deliveryOnly = defaultFlow && !hasVerification;
  const hasDeliveryActions = !defaultFlow && steps.some(step => step.stage !== "call" && step.stage !== "fix");
  const mainSteps = steps.filter(step => step.stage !== "fix" && !(hasDeliveryActions && step.stage === "call") &&
    (!defaultFlow || deliveryOnly || !deliveryStages.includes(step.stage)));
  const deliverySteps = defaultFlow && !deliveryOnly ? steps.filter(step => deliveryStages.includes(step.stage)) : [];
  const visibleWidth = Math.max(766, Math.floor(viewport));
  const inset = 78;
  const columns = Math.max(5, mainSteps.length, deliverySteps.length);
  const spacing = Math.min(158, (visibleWidth - inset * 2) / 5);
  const width = Math.max(visibleWidth, inset * 2 + cardWidth + spacing * (columns - 1));
  const first = (width - spacing * (columns - 1)) / 2;
  const place = (step: Step, column: number, y: number): Placed => ({ step, x: first + column * spacing, y });
  const main = mainSteps.map((step, index) => place(step, index, 64));
  const fixes = steps.find(step => step.stage === "fix");
  const watch = main.find(item => item.step.stage === "watch");
  const commit = main.find(item => item.step.stage === "commit");
  const review = main.find(item => item.step.stage === "review");
  const checks = defaultFlow ? main.filter(item => verificationStages.includes(item.step.stage)) : [];
  const returnTo = checks.find(item => item.step.enabled);
  const failures = checks.filter(item => item.step.enabled);
  const fixY = 216;
  const fix = fixes ? defaultFlow && returnTo
    ? { step: fixes, x: returnTo.x + 50, y: fixY }
    : place(fixes, 4, fixY) : undefined;
  const beforeFix = !defaultFlow && fix && review ? place(review.step, 3, fixY) : undefined;
  const deliveryY = fix ? 369 : 224;
  const delivery = deliverySteps.map((step, index) => place(step, index, deliveryY));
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
        {main.length > 0 && <LaneLabel text={defaultFlow ? (deliveryOnly ? "DELIVERY" : "WORKFLOW STEPS") : kind === "github" ? "PULL REQUEST" : "MERGE REQUEST"}
          x={first - cardWidth / 2} y={23} />}
        {main.length === 0 && !fix && <Text style={[styles.body, { margin: 24 }]}>Add a step to start this workflow.</Text>}
        <RowEdges row={main} />
        <RowEdges row={delivery} />
        {success && <>
          <Edge color={success.step.enabled && callTarget?.enabled ? colors.wire : colors.bypass} points={[
            [last.x + cardWidth / 2, last.y + cardHeight / 2],
            [last.x + cardWidth / 2 + 15, last.y + cardHeight / 2],
            [last.x + cardWidth / 2 + 15, success.y - 17],
            [success.x, success.y - 17], [success.x, success.y],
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
            [entry.x - cardWidth / 2 - 0.5, deliveryY + cardHeight / 2],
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
            <Edge color={repairColor} points={[[fix.x, failureY], [fix.x, fix.y]]} />
            <Edge color={repairColor} points={[
              [fix.x - cardWidth / 2, fixY + cardHeight / 2],
              [returnTo.x - cardWidth / 2 + 18, fixY + cardHeight / 2],
              [returnTo.x - cardWidth / 2 + 18, returnTo.y + cardHeight],
            ]} />
          </>}
          {!defaultFlow && watch && <Edge color={repairColor} points={[
            [watch.x, watch.y + cardHeight], [watch.x, 174],
            [(beforeFix ?? fix).x, 174], [(beforeFix ?? fix).x, fixY],
          ]} />}
          {!defaultFlow && commit && watch && <Edge color={repairColor} points={[
            [fix.x, fixY + cardHeight], [fix.x, 327], [commit.x, 327], [commit.x, commit.y + cardHeight],
          ]} />}
          {beforeFix && <Edge color={repairColor} points={[
            [beforeFix.x + cardWidth / 2, fixY + cardHeight / 2], [fix.x - cardWidth / 2, fixY + cardHeight / 2],
          ]} />}
          {(!defaultFlow || returnTo) && <LaneLabel text={defaultFlow ? "ON VERIFICATION FAILURE" : "ON CI FAILURE"}
            x={first - cardWidth / 2} y={193} conditional={canRepair} />}
          {defaultFlow && returnTo && <Text style={[diagram.note, { left: fix.x - cardWidth / 2 - 132, top: 270, backgroundColor: colors.canvas, color: canRepair ? colors.accentText : colors.muted }]}>Retry verification</Text>}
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
