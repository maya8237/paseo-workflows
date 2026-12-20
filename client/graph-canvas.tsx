import { useMemo, useRef, useState, type ComponentRef } from "react";
import { PanResponder, Platform, Pressable, ScrollView, Text, View, type PointerEvent as NativePointerEvent, type ViewStyle } from "react-native";
import { Icon, copyText } from "@getpaseo/plugin/client/ui";
import { type GraphNode, type WorkflowGraph, graphIssue } from "../shared/graph";
import { connectGraphNodes, graphClipboard, graphConnectionTarget, linearGraphOrder, moveGraphNode, pasteGraphNodes, readGraphClipboard, removeGraphNodes } from "../shared/graph-edit";
import { agentStages, stageLabel, type Agent, type Workflow } from "../shared/builder";
import { Edge, stepIcons } from "./canvas";
import { Action, CompactSelect, Field } from "./controls";
import { useWorkflowTheme } from "./theme";

let copiedNodes = "";
const tileSize = 92;
type Point = { x: number; y: number };
type Connection = { source: string; port: "next" | "failure" };
const shouldStartGraphDrag = (dx: number, dy: number) => Math.abs(dx) + Math.abs(dy) > 4;
type WebPointerEvent = NativePointerEvent;

function useWebPointerDrag(start: () => void, move: (delta: Point) => void, finish: (delta: Point, point: Point) => void) {
  const tracking = useRef<{ id: number; x: number; y: number; active: boolean } | undefined>(undefined);
  const dragged = useRef(false);
  const callbacks = useRef({ start, move, finish }); callbacks.current = { start, move, finish };
  const handlers = useMemo(() => ({
    onPointerDown: (event: WebPointerEvent) => {
      if (event.nativeEvent.button !== 0) return;
      event.stopPropagation();
      (event.currentTarget as unknown as { setPointerCapture?: (id: number) => void }).setPointerCapture?.(event.nativeEvent.pointerId);
      dragged.current = false;
      tracking.current = { id: event.nativeEvent.pointerId, x: event.nativeEvent.clientX, y: event.nativeEvent.clientY, active: false };
    },
    onPointerMove: (event: WebPointerEvent) => {
      const active = tracking.current;
      if (!active || active.id !== event.nativeEvent.pointerId) return;
      const delta = { x: event.nativeEvent.clientX - active.x, y: event.nativeEvent.clientY - active.y };
      if (!active.active && !shouldStartGraphDrag(delta.x, delta.y)) return;
      event.preventDefault();
      if (!active.active) { active.active = true; dragged.current = true; callbacks.current.start(); }
      callbacks.current.move(delta);
    },
    onPointerUp: (event: WebPointerEvent) => {
      const active = tracking.current;
      if (!active || active.id !== event.nativeEvent.pointerId) return;
      tracking.current = undefined;
      if (active.active) callbacks.current.finish({ x: event.nativeEvent.clientX - active.x, y: event.nativeEvent.clientY - active.y },
        { x: event.nativeEvent.clientX, y: event.nativeEvent.clientY });
    },
    onPointerCancel: (event: WebPointerEvent) => {
      if (tracking.current?.id !== event.nativeEvent.pointerId) return;
      tracking.current = undefined;
      callbacks.current.finish({ x: 0, y: 0 }, { x: event.nativeEvent.clientX, y: event.nativeEvent.clientY });
    },
  }), []);
  return { ...handlers, consumeDragClick: () => { const result = dragged.current; dragged.current = false; return result; } };
}
export const graphNodeLabel = (node: GraphNode, kind: Workflow["kind"]) => node.name || (node.kind === "legacy-delivery"
  ? "Git delivery and CI repair" : node.kind === "condition" ? "Condition" : node.kind === "retry" ? "Retry limit" : stageLabel(node.step.stage, kind));
const outputY = (port: Connection["port"]) => port === "failure" ? 72 : 46;

function ToolButton({ label, icon, onPress, active, disabled, danger, tooltipBelow }: {
  label: string; icon: string; onPress: () => void; active?: boolean; disabled?: boolean; danger?: boolean; tooltipBelow?: boolean;
}) {
  const { colors, focus } = useWorkflowTheme();
  const [hovered, setHovered] = useState(false);
  return <View>
    <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected: active, disabled }}
      disabled={disabled} onPress={onPress} onHoverIn={() => setHovered(true)} onHoverOut={() => setHovered(false)}
      onFocus={() => setHovered(true)} onBlur={() => setHovered(false)}
      style={({ pressed }) => [focus, { width: 32, height: 32, alignItems: "center", justifyContent: "center", borderRadius: 7,
        backgroundColor: active || pressed || hovered ? colors.field : "transparent", opacity: disabled ? 0.3 : 1 }]}>
      <Icon name={icon} color={danger ? colors.danger : active ? colors.accentText : colors.muted} size={16} />
    </Pressable>
    {hovered && !disabled && <View pointerEvents="none" style={{ position: "absolute", ...(tooltipBelow ? { top: 39 } : { bottom: 39 }), left: 0, paddingHorizontal: 9,
      paddingVertical: 5, borderRadius: 6, backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.border, minWidth: 100, zIndex: 80 }}>
      <Text numberOfLines={1} style={{ color: colors.text, fontSize: 11 }}>{label}</Text>
    </View>}
  </View>;
}

function OutputPort({ node, port, active, zoom, press, start, drag, finish }: {
  node: GraphNode; port: Connection["port"]; active: boolean; zoom: number; press: () => void;
  start: () => void; drag: (delta: Point) => void; finish: (delta: Point, point?: Point) => void;
}) {
  const { colors, focus } = useWorkflowTheme();
  const responder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => false,
    // Claim a port drag before the surrounding ScrollViews can interpret it as
    // a scroll gesture. The start handler remains false so taps still reach the
    // port's activation action.
    onMoveShouldSetPanResponderCapture: (_, gesture) => shouldStartGraphDrag(gesture.dx, gesture.dy),
    onMoveShouldSetPanResponder: (_, gesture) => shouldStartGraphDrag(gesture.dx, gesture.dy),
    onPanResponderGrant: start,
    onPanResponderMove: (_, gesture) => drag({ x: gesture.dx / zoom, y: gesture.dy / zoom }),
    onPanResponderRelease: (_, gesture) => finish({ x: gesture.dx / zoom, y: gesture.dy / zoom }),
    onPanResponderTerminate: () => finish({ x: 0, y: 0 }),
    onPanResponderTerminationRequest: () => false,
  }), [start, drag, finish, zoom]);
  const pointerDrag = useWebPointerDrag(start, delta => drag({ x: delta.x / zoom, y: delta.y / zoom }),
    (delta, point) => finish({ x: delta.x / zoom, y: delta.y / zoom }, point));
  const connected = Boolean(node[port]);
  const label = port === "failure" ? node.kind === "retry" ? "LIMIT" : "FAIL" : node.kind === "condition" ? "PASS" : "";
  const pathColor = port === "failure" ? colors.danger : colors.success;
  return <View style={{ position: "absolute", left: tileSize - 12, top: outputY(port) - 12, zIndex: 5 }}>
    <Pressable {...(Platform.OS === "web" ? pointerDrag : responder.panHandlers)} accessibilityRole="button" accessibilityLabel={`Connect ${node.id} ${port}`}
      accessibilityHint="Drag to another node, or activate to choose a connection."
      onPress={() => { if (Platform.OS === "web" && pointerDrag.consumeDragClick()) return; press(); }} hitSlop={5}
      style={[focus, { width: 24, height: 24, alignItems: "center", justifyContent: "center" },
        Platform.select({ web: { touchAction: "none" } as ViewStyle })]}>
      <View style={{ width: connected ? 10 : 17, height: connected ? 10 : 17, borderRadius: 9, borderWidth: 1.5,
        borderColor: pathColor, backgroundColor: active || connected ? pathColor : colors.panel,
        alignItems: "center", justifyContent: "center" }}>
        {!connected && <Icon name="Plus" size={10} color={active ? colors.panel : pathColor} />}
      </View>
    </Pressable>
    {label && <Text pointerEvents="none" style={{ position: "absolute", left: 26, top: 7, fontSize: 8,
      letterSpacing: 0.6, color: pathColor, fontWeight: "600" }}>{label}</Text>}
  </View>;
}

function GraphCard({ node, position, kind, subtitle, selected, entry, zoom, connecting, open, preview, move, connect, dragConnection, finishConnection, addAtStart }: {
  node: GraphNode; position: Point; kind: Workflow["kind"]; subtitle: string; selected: boolean; entry: boolean; zoom: number;
  connecting?: Connection; open: () => void; preview: (position: Point | null) => void; move: (position: Point) => void;
  connect: (port: Connection["port"]) => void; dragConnection: (port: Connection["port"], delta: Point) => void;
  finishConnection: (port: Connection["port"], delta: Point, point?: Point) => void;
  addAtStart?: () => void;
}) {
  const { colors, focus } = useWorkflowTheme();
  const origin = useRef(position);
  const responder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => false,
    // This responder is attached only to the card face, leaving output ports
    // free to claim their own connection drags.
    onMoveShouldSetPanResponderCapture: (_, gesture) => shouldStartGraphDrag(gesture.dx, gesture.dy),
    onMoveShouldSetPanResponder: (_, gesture) => shouldStartGraphDrag(gesture.dx, gesture.dy),
    onPanResponderGrant: () => { origin.current = position; },
    onPanResponderMove: (_, gesture) => preview({ x: Math.max(24, origin.current.x + gesture.dx / zoom), y: Math.max(40, origin.current.y + gesture.dy / zoom) }),
    onPanResponderRelease: (_, gesture) => {
      move({ x: Math.max(24, origin.current.x + gesture.dx / zoom), y: Math.max(40, origin.current.y + gesture.dy / zoom) }); preview(null);
    },
    onPanResponderTerminate: () => preview(null),
    onPanResponderTerminationRequest: () => false,
  }), [position, preview, move, zoom]);
  const pointerDrag = useWebPointerDrag(() => { origin.current = position; },
    delta => preview({ x: Math.max(24, origin.current.x + delta.x / zoom), y: Math.max(40, origin.current.y + delta.y / zoom) }),
    delta => { move({ x: Math.max(24, origin.current.x + delta.x / zoom), y: Math.max(40, origin.current.y + delta.y / zoom) }); preview(null); });
  const icon = node.kind === "condition" ? "GitFork" : node.kind === "retry" ? "RotateCcw" : node.kind === "legacy-delivery" ? "GitPullRequest" : stepIcons[node.step.stage];
  return <View style={{ position: "absolute", left: position.x, top: position.y,
    width: tileSize, height: 146, zIndex: selected ? 4 : 2, opacity: node.step.enabled ? 1 : 0.5 }}>
    {entry && <View style={{ position: "absolute", top: -22, left: 25, flexDirection: "row", alignItems: "center", gap: 4 }}>
      <Icon name="Play" size={9} color={colors.muted} /><Text style={{ color: colors.muted, fontSize: 9, fontWeight: "600", letterSpacing: 1 }}>START</Text>
      {addAtStart && <Pressable accessibilityRole="button" accessibilityLabel="Add node at start" onPress={addAtStart} hitSlop={4}
        style={[focus, { width: 18, height: 18, marginLeft: 3, borderRadius: 9, backgroundColor: colors.panel, borderWidth: 1,
          borderColor: colors.border, alignItems: "center", justifyContent: "center" }]}>
        <Icon name="Plus" size={10} color={colors.accentText} />
      </Pressable>}
    </View>}
    <Pressable {...(Platform.OS === "web" ? pointerDrag : responder.panHandlers)} accessibilityRole="button" accessibilityLabel={`${connecting ? "Connect to" : "Select"} ${graphNodeLabel(node, kind)}, ${node.id}`}
      accessibilityState={{ selected }} testID={`graph-node-face-${node.id}`}
      onPress={() => { if (Platform.OS === "web" && pointerDrag.consumeDragClick()) return; open(); }}
      style={({ pressed }) => [focus, { width: tileSize, height: tileSize, borderRadius: 18, borderWidth: selected ? 2 : 1,
        borderColor: selected ? colors.accent : colors.border, backgroundColor: pressed ? colors.field : colors.panel,
        alignItems: "center", justifyContent: "center", boxShadow: selected ? `0 0 0 4px ${colors.halo}` : "0 3px 8px #00000008" },
        Platform.select({ web: { touchAction: "none" } as ViewStyle })]}>
      <Icon name={icon} size={34} color={selected ? colors.accentText : colors.text} />
      <View style={{ position: "absolute", top: 7, right: 7, opacity: selected ? 0.6 : 0.2 }}><Icon name="GripVertical" size={12} color={colors.muted} /></View>
      {!node.step.enabled && <Text style={{ position: "absolute", bottom: 7, color: colors.muted, fontSize: 9 }}>OFF</Text>}
    </Pressable>
    <Pressable accessibilityRole="button" accessibilityLabel={`Connect to ${node.id}`} onPress={open} hitSlop={8}
      style={[focus, { position: "absolute", left: -12, top: 34, width: 24, height: 24, alignItems: "center", justifyContent: "center" }]}>
      <View style={{ width: 10, height: 10, borderWidth: 1.5, borderColor: colors.control, borderRadius: 6, backgroundColor: colors.panel }} />
    </Pressable>
    {(["next", "failure"] as const).filter(port => port === "next" || selected || node.failure || node.kind === "condition" || node.kind === "retry").map(port =>
      <OutputPort key={port} node={node} port={port} zoom={zoom} active={connecting?.source === node.id && connecting.port === port}
        press={() => connect(port)}
        start={() => connect(port)} drag={delta => dragConnection(port, delta)} finish={(delta, point) => finishConnection(port, delta, point)} />)}
    <Pressable accessibilityRole="button" accessibilityLabel={`Edit ${graphNodeLabel(node, kind)}`} onPress={open}
      style={[focus, { position: "absolute", top: tileSize + 10, left: -40, width: tileSize + 80, alignItems: "center", gap: 3 }]}>
      <Text numberOfLines={1} style={{ color: colors.text, fontSize: 12, fontWeight: "600", letterSpacing: -0.15 }}>{graphNodeLabel(node, kind)}</Text>
      <Text numberOfLines={1} style={{ color: colors.muted, fontSize: 10.5 }}>{subtitle}</Text>
    </Pressable>
  </View>;
}

function curve(from: Point, to: Point): [number, number][] {
  const bend = Math.max(65, Math.abs(to.x - from.x) / 2);
  return Array.from({ length: 25 }, (_, index) => {
    const t = index / 24; const u = 1 - t;
    return [u ** 3 * from.x + 3 * u ** 2 * t * (from.x + bend) + 3 * u * t ** 2 * (to.x - bend) + t ** 3 * to.x,
      u ** 3 * from.y + 3 * u ** 2 * t * from.y + 3 * u * t ** 2 * to.y + t ** 3 * to.y];
  });
}

export function GraphCanvas({ graph, kind, agents, workflows = [], selected, select, change, onAddNode, canvasHeight = 560 }: {
  graph: WorkflowGraph; kind: Workflow["kind"]; agents: Agent[]; workflows?: Workflow[]; selected: string | null;
  select: (id: string | null) => void; change: (graph: WorkflowGraph) => void; onAddNode?: (after?: string, atStart?: boolean) => void; canvasHeight?: number;
}) {
  const { colors, styles } = useWorkflowTheme();
  const [viewport, setViewport] = useState(700);
  const [zoom, setZoom] = useState(1);
  const [panning, setPanning] = useState(false);
  const [multiple, setMultiple] = useState(false);
  const [selection, setSelection] = useState<string[]>([]);
  const [connection, setConnection] = useState<Connection>();
  const [edge, setEdge] = useState<Connection>();
  const [endpoint, setEndpoint] = useState<Point>();
  const [moving, setMoving] = useState<{ id: string; position: Point }>();
  const [message, setMessage] = useState("");
  const [menu, setMenu] = useState(false);
  const [pasteText, setPasteText] = useState<string | null>(null);
  const horizontal = useRef<ComponentRef<typeof ScrollView>>(null); const vertical = useRef<ComponentRef<typeof ScrollView>>(null);
  const scroll = useRef({ x: 0, y: 0 }); const panStart = useRef({ x: 0, y: 0 });
  const pan = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onPanResponderGrant: () => { panStart.current = { ...scroll.current }; },
    onPanResponderMove: (_, gesture) => {
      horizontal.current?.scrollTo({ x: Math.max(0, panStart.current.x - gesture.dx), animated: false });
      vertical.current?.scrollTo({ y: Math.max(0, panStart.current.y - gesture.dy), animated: false });
    },
  }), []);
  const columns = Math.max(1, Math.floor((viewport - 80) / 220));
  const positions = graph.nodes.map((node, index) => moving?.id === node.id ? moving.position : node.position
    ?? { x: 70 + index % columns * 220, y: 116 + Math.floor(index / columns) * 210 });
  const extent = { width: Math.max(300, ...positions.map(position => position.x + tileSize + 90)),
    height: Math.max(300, ...positions.map(position => position.y + 190)) };
  const width = Math.max(viewport / zoom, extent.width);
  const height = Math.max(canvasHeight / zoom, extent.height);
  const selectedIds = multiple ? selection.filter(id => graph.nodes.some(node => node.id === id))
    : selected && graph.nodes.some(node => node.id === selected) ? [selected] : [];
  const order = linearGraphOrder(graph);
  const issue = graphIssue(graph);
  const connect = (value: Connection) => { setConnection(value); setEdge(undefined); setMenu(false); };
  const link = (value: Connection, target: string) => {
    change(connectGraphNodes(graph, value.source, value.port, target));
    setConnection(undefined); setEndpoint(undefined); setEdge(value);
  };
  const open = (node: GraphNode) => {
    if (connection) link(connection, node.id);
    else if (multiple) setSelection(ids => ids.includes(node.id) ? ids.filter(id => id !== node.id) : [...ids, node.id]);
    else { select(node.id); setEdge(undefined); }
  };
  const connectionPoint = (index: number, port: Connection["port"], delta: Point = { x: 0, y: 0 }) =>
    ({ x: positions[index].x + tileSize + delta.x, y: positions[index].y + outputY(port) + delta.y });
  const finishConnection = (index: number, port: Connection["port"], delta: Point, screenPoint?: Point) => {
    const end = connectionPoint(index, port, delta);
    const hit = Platform.OS === "web" && screenPoint ? globalThis.document.elementFromPoint(screenPoint.x, screenPoint.y)
      ?.closest("[data-testid^='graph-node-face-']")?.getAttribute("data-testid")?.slice("graph-node-face-".length) : undefined;
    const target = graph.nodes.find(node => node.id === hit) ?? graphConnectionTarget(graph.nodes, positions, graph.nodes[index].id, end, tileSize);
    if (target) link({ source: graph.nodes[index].id, port }, target.id);
    setEndpoint(undefined);
  };
  const copy = async () => {
    copiedNodes = graphClipboard(graph.nodes, selectedIds, graph.entry);
    try { await copyText(copiedNodes); } catch { /* Keep the internal clipboard available. */ }
    setMessage(`Copied ${selectedIds.length} node${selectedIds.length === 1 ? "" : "s"}.`); setMenu(false);
  };
  const paste = (text = copiedNodes) => {
    try {
      const result = pasteGraphNodes(graph, readGraphClipboard(text), selected ?? undefined);
      change(result.graph); select(result.ids[0]); setSelection(result.ids); setPasteText(null); setMenu(false);
      setMessage("Pasted. Check connections before running.");
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)); }
  };
  const duplicate = () => {
    try {
      const copied = graph.nodes.filter(node => selectedIds.includes(node.id)).sort((a, b) => Number(b.id === graph.entry) - Number(a.id === graph.entry));
      const result = pasteGraphNodes(graph, copied, selected ?? undefined);
      change(result.graph); select(result.ids[0]); setSelection(result.ids); setMessage("Nodes duplicated.");
    } catch (error) { setMessage(error instanceof Error ? error.message : String(error)); }
  };
  const remove = () => { change(removeGraphNodes(graph, selectedIds)); select(null); setSelection([]); setEdge(undefined); setConnection(undefined); };
  const clearEdge = (value: Connection) => {
    change({ ...graph, nodes: graph.nodes.map(node => node.id === value.source ? { ...node, [value.port]: null } : node) });
    setConnection(undefined); setEdge(undefined); setEndpoint(undefined);
  };
  const fit = () => {
    setZoom(Math.max(0.08, Math.min(1, viewport / extent.width, (canvasHeight - 60) / extent.height)));
    horizontal.current?.scrollTo({ x: 0, animated: false }); vertical.current?.scrollTo({ y: 0, animated: false });
  };
  const floating: ViewStyle = { backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.border, borderRadius: 11,
    boxShadow: "0 3px 12px #0000000a", flexDirection: "row", alignItems: "center", padding: 4, gap: 2 };
  const dots = Platform.select({ web: { backgroundImage: `radial-gradient(circle, ${colors.dots} 0.8px, transparent 1px)`, backgroundSize: "24px 24px" } as ViewStyle });
  const activeEdge = connection ?? edge;
  const edgeSource = graph.nodes.find(node => node.id === activeEdge?.source);
  return <View onLayout={event => setViewport(event.nativeEvent.layout.width)} style={{ height: canvasHeight, backgroundColor: colors.canvas, overflow: "hidden" }}>
    <ScrollView ref={horizontal} horizontal showsHorizontalScrollIndicator={false} scrollEnabled={!panning && !endpoint && !moving}
      onScroll={event => { scroll.current.x = event.nativeEvent.contentOffset.x; }} scrollEventThrottle={16}>
      <ScrollView ref={vertical} nestedScrollEnabled showsVerticalScrollIndicator={false}
        scrollEnabled={!panning && !endpoint && !moving} style={{ height: canvasHeight }}
        onScroll={event => { scroll.current.y = event.nativeEvent.contentOffset.y; }} scrollEventThrottle={16}>
        <View style={{ width: width * zoom, height: height * zoom }}>
          <View accessibilityLabel="Editable workflow graph" style={[{ position: "absolute", width, height, backgroundColor: colors.canvas,
            transform: [{ scale: zoom }], transformOrigin: "top left" }, dots]}>
            {Platform.OS !== "web" && <View pointerEvents="none" style={{ position: "absolute", width: viewport, height: canvasHeight }}>
              {Array.from({ length: Math.ceil(viewport / 24) * 24 }, (_, index) => <View key={index} style={{ position: "absolute",
                left: index % Math.ceil(viewport / 24) * 24, top: Math.floor(index / Math.ceil(viewport / 24)) * 24,
                width: 2, height: 2, borderRadius: 1, backgroundColor: colors.dots }} />)}
            </View>}
            {graph.nodes.flatMap((node, index) => (["next", "failure"] as const).flatMap(port => {
              const targetIndex = graph.nodes.findIndex(item => item.id === node[port]);
              if (targetIndex < 0) return [];
              const from = connectionPoint(index, port); const to = { x: positions[targetIndex].x, y: positions[targetIndex].y + 46 };
              const points = curve(from, to); const center = points[12];
              const active = activeEdge?.source === node.id && activeEdge.port === port;
              return <View key={`${node.id}-${port}`} pointerEvents="box-none" style={{ position: "absolute", width, height }}>
                <View pointerEvents="none" style={{ position: "absolute", width, height, opacity: active ? 1 : 0.55 }}>
                  <Edge arrow={false} color={port === "failure" ? colors.danger : colors.success} points={points} />
                </View>
                <Pressable accessibilityRole="button" accessibilityLabel={`Edit ${port} connection from ${graphNodeLabel(node, kind)}`}
                  onPress={() => { setEdge({ source: node.id, port }); setConnection(undefined); }} hitSlop={8}
                  style={{ position: "absolute", left: center[0] - 11, top: center[1] - 11, width: 22, height: 22, borderRadius: 12,
                    alignItems: "center", justifyContent: "center", backgroundColor: selected === node.id || active ? colors.panel : "transparent",
                    borderWidth: selected === node.id || active ? 1 : 0, borderColor: colors.border }}>
                  {(selected === node.id || active) && <Icon name="Link2" size={11} color={colors.muted} />}
                </Pressable>
              </View>;
            }))}
            {connection && endpoint && (() => {
              const sourceIndex = graph.nodes.findIndex(node => node.id === connection.source);
              return sourceIndex < 0 ? null : <Edge color={connection.port === "failure" ? colors.danger : colors.success} arrow={false} points={curve(connectionPoint(sourceIndex, connection.port), endpoint)} />;
            })()}
            {graph.nodes.map((node, index) => {
              const agent = agents.find(agent => agent.id === node.step.agentId);
              const routes = Object.values(node.step.routes ?? {}).filter(Boolean).length;
              const subtitle = node.kind === "condition" ? "Pass / fail" : node.kind === "retry" ? `Up to ${node.maxVisits ?? 1} retries`
                : node.kind === "legacy-delivery" ? "Git delivery" : node.step.stage === "call"
                  ? routes ? `${routes} workflow routes` : workflows.find(item => item.id === node.step.targetWorkflowId)?.name ?? "Choose workflow"
                  : agentStages.has(node.step.stage) ? agent?.name ?? "Choose agent"
                    : node.step.commands.length ? `${node.step.commands.length} command${node.step.commands.length === 1 ? "" : "s"}` : stageLabel(node.step.stage, kind);
              return <GraphCard key={node.id} node={node} position={positions[index]} kind={kind} subtitle={subtitle} selected={selectedIds.includes(node.id)}
                entry={graph.entry === node.id} zoom={zoom} connecting={connection} open={() => open(node)}
                preview={position => setMoving(position ? { id: node.id, position } : undefined)}
                move={position => change({ ...graph, nodes: graph.nodes.map(item => item.id === node.id ? { ...item, position } : item) })}
                connect={port => connect({ source: node.id, port })}
                dragConnection={(port, delta) => setEndpoint(connectionPoint(index, port, delta))}
                finishConnection={(port, delta, point) => finishConnection(index, port, delta, point)}
                addAtStart={onAddNode && graph.entry === node.id ? () => { setConnection(undefined); setEndpoint(undefined); setEdge(undefined); onAddNode(undefined, true); } : undefined} />;
            })}
          </View>
        </View>
      </ScrollView>
    </ScrollView>
    {panning && <View {...pan.panHandlers} style={[{ position: "absolute", inset: 0 }, Platform.select({ web: { cursor: "grab" } as unknown as ViewStyle })]} />}
    {!graph.nodes.length && <View style={{ position: "absolute", inset: 0, alignItems: "center", justifyContent: "center", gap: 12 }}>
      <View style={{ padding: 20, borderRadius: 22, backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.border }}><Icon name="Workflow" color={colors.muted} size={34} /></View>
      <Text style={{ color: colors.text, fontSize: 16, fontWeight: "600" }}>Start with your first node</Text>
      {onAddNode ? <Action label="Add first node" icon="Plus" onPress={() => onAddNode()} /> : <Text style={styles.muted}>Add a node to build your workflow.</Text>}
    </View>}
    {selectedIds.length > 0 && <View style={[floating, { position: "absolute", top: 16, left: 16 }]}>
      {multiple && <Text style={{ color: colors.muted, fontSize: 11, paddingHorizontal: 6 }}>{selectedIds.length} selected</Text>}
      <ToolButton tooltipBelow label="Copy nodes" icon="Copy" onPress={() => void copy()} />
      <ToolButton tooltipBelow label="Duplicate nodes" icon="CopyPlus" onPress={duplicate} />
      <ToolButton tooltipBelow label="Move earlier" icon="ArrowLeft" disabled={!selected || !order || order.indexOf(selected) <= 0} onPress={() => selected && change(moveGraphNode(graph, selected, -1))} />
      <ToolButton tooltipBelow label="Move later" icon="ArrowRight" disabled={!selected || !order || order.indexOf(selected) >= order.length - 1} onPress={() => selected && change(moveGraphNode(graph, selected, 1))} />
      <View style={{ width: 1, height: 18, backgroundColor: colors.border, marginHorizontal: 3 }} />
      <ToolButton tooltipBelow label="Delete selected nodes" icon="Trash2" danger onPress={remove} />
    </View>}
    {activeEdge && edgeSource && <View style={[floating, { position: "absolute", left: 16, bottom: 64, maxWidth: Math.max(200, viewport - 32) }]}>
      <Icon name="Link2" color={colors.muted} size={14} />
      <Text numberOfLines={1} style={{ color: colors.text, fontSize: 11, flexShrink: 1, paddingHorizontal: 4 }}>{connection ? "Choose a destination" : `${graphNodeLabel(edgeSource, kind)} · ${activeEdge.port === "failure" ? "Failure" : "Next"}`}</Text>
      <ToolButton label="Remove connection" icon="Unlink" danger onPress={() => clearEdge(activeEdge)} />
      <ToolButton label="Cancel connection" icon="X" onPress={() => { setConnection(undefined); setEdge(undefined); setEndpoint(undefined); }} />
    </View>}
    <View style={[floating, { position: "absolute", left: 16, bottom: 16 }]}>
      <ToolButton label="Zoom out" icon="Minus" disabled={zoom <= 0.08} onPress={() => setZoom(value => Math.max(0.08, value - 0.1))} />
      <Text style={{ color: colors.muted, fontSize: 10, minWidth: 32, textAlign: "center" }}>{Math.round(zoom * 100)}%</Text>
      <ToolButton label="Zoom in" icon="Plus" disabled={zoom >= 1.8} onPress={() => setZoom(value => Math.min(1.8, value + 0.1))} />
      <ToolButton label="Fit workflow" icon="Maximize" onPress={fit} />
      <View style={{ width: 1, height: 18, backgroundColor: colors.border, marginHorizontal: 3 }} />
      <ToolButton label="Pan canvas" icon="Hand" active={panning} onPress={() => setPanning(value => !value)} />
      <ToolButton label="More canvas actions" icon="Ellipsis" active={menu} onPress={() => { setMenu(value => !value); setPasteText(null); }} />
    </View>
    {menu && <View style={{ position: "absolute", left: 16, bottom: 64, width: 215, padding: 7, borderRadius: 11,
      backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.border, gap: 3 }}>
      <Action label="Select multiple nodes" icon="SquareDashedMousePointer" active={multiple} quiet onPress={() => { setMultiple(value => !value); setSelection(selected ? [selected] : []); setMenu(false); }} />
      <Action label="Paste nodes" icon="Clipboard" quiet onPress={() => copiedNodes ? paste() : (setPasteText(""), setMenu(false))} />
      <Action label="Paste from text…" icon="ClipboardPaste" quiet onPress={() => { setPasteText(""); setMenu(false); }} />
    </View>}
    {pasteText !== null && <View style={{ position: "absolute", left: 16, bottom: 64, width: Math.min(360, viewport - 32), padding: 14, gap: 10,
      backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.border, borderRadius: 12 }}>
      <Field label="Paste copied nodes" value={pasteText} edit={setPasteText} multiline />
      <View style={styles.row}><Action label="Insert nodes" icon="Plus" disabled={!pasteText.trim()} onPress={() => paste(pasteText)} />
        <Action label="Cancel" quiet onPress={() => setPasteText(null)} /></View>
    </View>}
    {(issue || message) && !activeEdge && !menu && pasteText === null && <Pressable onPress={() => setMessage("")}
      style={{ position: "absolute", bottom: 21, right: 16, maxWidth: Math.max(160, viewport - 310), padding: 7, borderRadius: 7, backgroundColor: colors.canvas }}>
      <Text numberOfLines={2} accessibilityLiveRegion="polite" style={{ color: issue ? colors.danger : colors.muted, fontSize: 10.5 }}>{issue || message}</Text>
    </Pressable>}
  </View>;
}

export function GraphNodeConnections({ node, graph, change, kind }: {
  node: GraphNode; graph: WorkflowGraph; change: (graph: WorkflowGraph) => void; kind: Workflow["kind"];
}) {
  const { styles, colors } = useWorkflowTheme();
  const [connections, setConnections] = useState(false);
  const update = (patch: Partial<GraphNode>) => change({ ...graph, nodes: graph.nodes.map(item => item.id === node.id ? { ...item, ...patch } : item) });
  const options = [{ value: "", label: "End" }, ...graph.nodes.map(item => ({ value: item.id, label: `${graphNodeLabel(item, kind)} · ${item.id}` }))];
  return <View style={styles.stack}>
    <Field label="Node name" value={node.name ?? ""} edit={name => update({ name: name || undefined })} placeholder={graphNodeLabel(node, kind)} />
    <Pressable accessibilityRole="button" accessibilityLabel="Connection settings" accessibilityState={{ expanded: connections }}
      onPress={() => setConnections(value => !value)} style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingVertical: 7 }}>
      <Text style={[styles.body, { fontSize: 12, fontWeight: "600" }]}>Connections</Text>
      <Icon name={connections ? "ChevronDown" : "ChevronRight"} size={14} color={colors.muted} />
    </Pressable>
    {connections && <View style={styles.stack}>
    <Action label={graph.entry === node.id ? "Starting node" : "Start workflow here"} active={graph.entry === node.id}
      onPress={() => change({ ...graph, entry: node.id })} />
    <CompactSelect label={node.kind === "condition" ? "On pass" : node.kind === "retry" ? "Retry target" : "Next node"} value={node.next ?? ""} options={options} onValueChange={next => update({ next: next || null })} />
    <CompactSelect label={node.kind === "retry" ? "When retry limit is reached" : "On failure"}
      value={node.continueOnFailure && !node.failure ? "continue" : node.failure ?? ""}
      options={[{ value: "", label: "Fail run" },
        ...(node.kind === "retry" ? [] : [{ value: "continue", label: "Continue to next node" }]),
        ...options.slice(1)]}
      onValueChange={value => update({ failure: value && value !== "continue" ? value : null,
        continueOnFailure: value === "continue" })} />
      <Text selectable style={[styles.muted, { fontSize: 10, opacity: 0.7 }]}>ID · {node.id}</Text>
    </View>}
    {node.kind === "retry" && <Field label="Maximum retry visits" value={String(node.maxVisits ?? 1)} numeric edit={text => update({ maxVisits: Number(text) })} />}
    {node.kind === "legacy-delivery" && <Text style={styles.muted}>This group preserves Git delivery, approvals, CI repairs, and resume behavior.</Text>}
  </View>;
}
