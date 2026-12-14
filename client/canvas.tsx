import { StyleSheet, View } from "react-native";
import type { Stage } from "../shared/builder";
import { useWorkflowTheme } from "./theme";

export const stepIcons: Record<Stage, string> = {
  fetch: "Download", plan: "ListChecks", implement: "CodeXml", check: "Terminal", review: "ShieldCheck",
  fix: "Wrench", final: "ClipboardCheck", branch: "GitBranch", commit: "GitCommitHorizontal",
  push: "Upload", mergeRequest: "GitPullRequest", watch: "Activity", call: "Workflow", custom: "Blocks",
};

type Point = [x: number, y: number];

export function Edge({ points, color, arrow = true }: { points: Point[]; color?: string; arrow?: boolean }) {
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
