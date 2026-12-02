"use client";

/**
 * PROTOTYPE fork of `ChainFlowGraph` with the bin variants:
 *
 * - `current`: the chart as built (bins as plain record columns).
 * - `a`: bins in their own columns, drawn open on a quiet storage lane.
 * - `b`: the record columns stay; bins are waypoints on the links in the gaps.
 * - `c`: the record chain at rest; a focused lineage shows its own bins as
 *   waypoints, and "Show all bins" pins every bin.
 *
 * It also hosts the peek (`?sheet=3`), anchored to the clicked node.
 */
import {
  Background,
  BackgroundVariant,
  Controls,
  NodeToolbar,
  Position,
  ReactFlow,
  getNodesBounds,
  useReactFlow,
  useStore,
  type Edge,
  type Node,
  type NodeTypes,
} from "@xyflow/react";
import "@xyflow/react/dist/base.css";
import { CheckIcon } from "@phosphor-icons/react/dist/ssr";
import { useEffect, useState, type ReactNode } from "react";
import { isStorageBinNodeId } from "@/lib/chain-of-custody/bin-routes";
import { cn } from "@/lib/utils";
import {
  FLOW_FIT_PADDING,
  FLOW_HEADER_WIDTH,
  FLOW_INFERRED_DASHARRAY,
  FLOW_MAX_ZOOM,
  FLOW_MIN_ZOOM,
  FLOW_NARROW_CANVAS_PX,
  FLOW_NARROW_INSET_PX,
  FLOW_NARROW_ZOOM,
  FLOW_NODE_BOX_HEIGHT,
  FLOW_NODE_BOX_WIDTH,
  FLOW_NODE_SIZE,
  GRAPH_CANVAS_CLASS,
  GRAPH_CONTROLS_CLASS,
  GRAPH_DOTS,
  STORAGE_BIN_KINDS,
  type LineageNodeKind,
} from "../chain-constants";
import { ChainEdge, type ChainEdgeData } from "../chain-edge";
import { ChainNode, FlowColumnNode, FlowGroupNode, type FlowGroupNodeData } from "../chain-node";
import { placeEdgeLabels } from "../flow-edge-geometry";
import { flowColumnId, flowLighting, layoutFlow, type FlowLayout } from "../flow-layout";
import { reachableNodeIds } from "../use-chain-graph";
import { BinColumnNode, BinLaneNode, BinWaypointNode } from "./bin-nodes";
import type { BinVariant } from "./params";
import { layoutWaypoints, placeMidpointLabels, waypointRecordEdges } from "./waypoint-layout";

const nodeTypes: NodeTypes = {
  chainNode: ChainNode,
  flowGroup: FlowGroupNode,
  flowColumn: FlowColumnNode,
  binColumn: BinColumnNode,
  binWaypoint: BinWaypointNode,
  binLane: BinLaneNode,
};
const edgeTypes = { chainEdge: ChainEdge };

const NODE_WRAPPER_CLASS = "focus-visible:outline-none";
const LEGEND_SAMPLE_WIDTH = 24;
const LEGEND_SAMPLE_HEIGHT = 6;
const WARNINGS_TOP_PX = 16;
const LANE_WIDTH = 152;
const LANE_PAD_Y = 16;
const WAYPOINT_HALF = 10;
const PEEK_OFFSET = 4;
const PASSIVE_TYPES = new Set(["flowColumn", "binLane"]);

function FrameFlow({ nodeCount, topInsetPx }: { nodeCount: number; topInsetPx: number }) {
  const { fitBounds, getNodes, setViewport } = useReactFlow();
  const canvasWidth = useStore((state) => state.width);
  const canvasHeight = useStore((state) => state.height);
  const narrow = canvasWidth < FLOW_NARROW_CANVAS_PX;
  // Imperative canvas sync with React Flow's viewport (as in ChainFlowGraph).
  useEffect(() => {
    if (nodeCount === 0 || canvasWidth === 0 || canvasHeight === 0) return;
    const bounds = getNodesBounds(getNodes());
    if (!narrow) {
      void fitBounds(bounds, { padding: FLOW_FIT_PADDING });
      return;
    }
    void setViewport({ x: FLOW_NARROW_INSET_PX - bounds.x * FLOW_NARROW_ZOOM, y: topInsetPx - bounds.y * FLOW_NARROW_ZOOM, zoom: FLOW_NARROW_ZOOM });
  }, [fitBounds, getNodes, setViewport, narrow, canvasWidth, canvasHeight, nodeCount, topInsetPx]);
  return null;
}

export interface ProtoFlowGraphProps {
  variant: BinVariant;
  /** The full graph, bins included. */
  nodes: Node[];
  edges: Edge[];
  /** The same lineage built without bins (B, C place records from it). */
  restNodes: Node[];
  restEdges: Edge[];
  warnings: string[];
  labelMode: "kg" | "pct";
  focusNodeIds?: Set<string> | null;
  onNodeClick: (node: Node) => void;
  onPaneClick?: () => void;
  /** `?sheet=3`: the peek's record and its content. */
  peekNodeId?: string | null;
  renderPeek?: (nodeId: string) => ReactNode;
}

/** A: bins as their own column kind, open marks on a quiet lane. */
function laneNodes(layout: FlowLayout): Node[] {
  const lanes: Node[] = [];
  for (const kind of STORAGE_BIN_KINDS) {
    const header = layout.nodes.find((node) => node.id === flowColumnId(kind));
    if (!header) continue;
    const members = layout.nodes.filter((node) => node.type !== "flowColumn" && (node.data as { kind?: LineageNodeKind }).kind === kind);
    const bottom = Math.max(...members.map((node) => node.position.y + FLOW_NODE_BOX_HEIGHT));
    const x = header.position.x + (FLOW_HEADER_WIDTH - LANE_WIDTH) / 2;
    const y = header.position.y - LANE_PAD_Y;
    const height = bottom + LANE_PAD_Y - y;
    lanes.push({
      id: `lane:${kind}`,
      type: "binLane",
      position: { x, y },
      width: LANE_WIDTH,
      height,
      selectable: false,
      focusable: false,
      draggable: false,
      zIndex: -1,
      className: "pointer-events-none",
      data: { width: LANE_WIDTH, height },
    });
  }
  return lanes;
}

export function ProtoFlowGraph({
  variant,
  nodes,
  edges,
  restNodes,
  restEdges,
  warnings,
  labelMode,
  focusNodeIds,
  onNodeClick,
  onPaneClick,
  peekNodeId,
  renderPeek,
}: ProtoFlowGraphProps) {
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  const [showAllBins, setShowAllBins] = useState(false);
  const [warningsHeight, setWarningsHeight] = useState(0);
  const measureWarnings = (element: HTMLDivElement | null) => {
    if (!element) return;
    const observer = new ResizeObserver(() => setWarningsHeight(element.offsetHeight));
    observer.observe(element);
    return () => {
      observer.disconnect();
      setWarningsHeight(0);
    };
  };
  const [expandedKinds, setExpandedKinds] = useState<ReadonlySet<LineageNodeKind>>(new Set());
  const setExpanded = (kind: LineageNodeKind, expanded: boolean) =>
    setExpandedKinds((current) => {
      const next = new Set(current);
      if (expanded) next.add(kind);
      else next.delete(kind);
      return next;
    });
  const layoutOptions = { expandedKinds, onCollapse: (kind: LineageNodeKind) => setExpanded(kind, false) };
  const lineageOf = (recordId: string) => reachableNodeIds(recordId, edges);

  const waypoints = variant === "b" || variant === "c";
  const binIds = nodes.filter((node) => isStorageBinNodeId(node.id)).map((node) => node.id);

  let layout: FlowLayout;
  let recordEdges: Edge[] = edges;
  let centres: Map<string, { x: number; y: number }> | null = null;
  if (waypoints) {
    // C: the lit lineage's own bins, unless every bin is pinned.
    let shown: Set<string>;
    if (variant === "b" || showAllBins) {
      shown = new Set(binIds);
    } else {
      const base = layoutFlow(restNodes, restEdges, layoutOptions);
      const hovered = hoveredNodeId ? base.nodes.find((node) => node.id === hoveredNodeId) ?? nodes.find((node) => node.id === hoveredNodeId) : null;
      const members = hovered?.type === "flowGroup" ? (hovered.data as unknown as FlowGroupNodeData).memberIds : hoveredNodeId ? [hoveredNodeId] : [];
      const litIds = new Set<string>();
      for (const member of members) for (const id of lineageOf(member) ?? []) litIds.add(id);
      if (members.length === 0) for (const id of focusNodeIds ?? []) litIds.add(id);
      shown = new Set(binIds.filter((id) => litIds.has(id)));
    }
    recordEdges = waypointRecordEdges(edges, restEdges, shown);
    const placed = layoutWaypoints(restNodes, restEdges, nodes.filter((node) => shown.has(node.id)), recordEdges, layoutOptions);
    layout = placed;
    centres = placed.centres;
  } else {
    const columns = layoutFlow(nodes, edges, layoutOptions);
    layout = variant === "a"
      ? {
          ...columns,
          nodes: [
            ...laneNodes(columns),
            ...columns.nodes.map((node) => (isStorageBinNodeId(node.id) ? { ...node, type: "binColumn" } : node)),
          ],
        }
      : columns;
  }

  const selectedDisplayIds = new Set(
    nodes.filter((node) => (node.data as { highlighted?: boolean }).highlighted).map((node) => layout.displayIdOf(node.id)),
  );
  const lit = flowLighting(layout, recordEdges, hoveredNodeId, focusNodeIds, (recordId) => lineageOf(recordId));

  const displayNodes = layout.nodes.map((node) => {
    if (PASSIVE_TYPES.has(node.type ?? "")) return node;
    const isGroup = node.type === "flowGroup";
    return {
      ...node,
      className: NODE_WRAPPER_CLASS,
      data: {
        ...node.data,
        dimmed: lit ? !lit.nodeIds.has(node.id) : false,
        lit: lit?.nodeIds.has(node.id) ?? false,
        current: node.id === hoveredNodeId || (isGroup && selectedDisplayIds.has(node.id)),
      },
    };
  });
  const litEdge = (graphEdge: Edge) => lit?.edgeIds.has(graphEdge.id) ?? false;
  const labelText = (graphEdge: Edge) => {
    const data = graphEdge.data as ChainEdgeData | undefined;
    if (!data || data.variant === "equipment") return null;
    return (labelMode === "pct" ? data.pctLabel : data.kgLabel) ?? null;
  };
  const centreOf = centres ?? new Map(
    layout.nodes.map((node) => [node.id, { x: node.position.x + FLOW_NODE_BOX_WIDTH / 2, y: node.position.y + FLOW_NODE_SIZE / 2 }]),
  );
  const halfOf = (id: string) => (waypoints && isStorageBinNodeId(id) ? WAYPOINT_HALF : FLOW_NODE_SIZE / 2);
  const labelled = layout.edges.flatMap((graphEdge) => {
    const text = labelText(graphEdge);
    const source = centreOf.get(graphEdge.source);
    const target = centreOf.get(graphEdge.target);
    if (!lit?.chipEdgeIds.has(graphEdge.id) || !text || !source || !target) return [];
    return [{
      id: graphEdge.id,
      source: graphEdge.source,
      target: graphEdge.target,
      sourceX: source.x + halfOf(graphEdge.source),
      sourceY: source.y,
      targetX: target.x - halfOf(graphEdge.target),
      targetY: target.y,
      text,
    }];
  });
  const labels = waypoints ? placeMidpointLabels(labelled) : placeEdgeLabels(labelled);
  const displayEdges = [...layout.edges]
    .sort((left, right) => Number(litEdge(left)) - Number(litEdge(right)))
    .map((graphEdge) => ({
      ...graphEdge,
      data: {
        ...graphEdge.data,
        lit: litEdge(graphEdge),
        labelText: labels.has(graphEdge.id) ? labelText(graphEdge) : null,
        dimmed: lit ? !litEdge(graphEdge) : false,
        labelX: labels.get(graphEdge.id)?.x,
        labelY: labels.get(graphEdge.id)?.y,
      } satisfies ChainEdgeData,
    }));
  const showsInferred = layout.edges.some((graphEdge) => (graphEdge.data as ChainEdgeData | undefined)?.inferred);

  const openNode = (node: Node) => {
    if (PASSIVE_TYPES.has(node.type ?? "")) return;
    if (node.type === "flowGroup") {
      setHoveredNodeId(null);
      setExpanded((node.data as unknown as FlowGroupNodeData).kind, true);
      return;
    }
    // The page reads the record's own data; waypoints and bin columns carry it unchanged.
    onNodeClick({ ...node, type: "chainNode" });
  };

  const peekDisplayId = peekNodeId ? layout.displayIdOf(peekNodeId) : null;
  const peekShown = peekDisplayId != null && displayNodes.some((node) => node.id === peekDisplayId);

  return (
    <div className="h-full w-full">
      {warnings.length > 0 ? (
        <div ref={measureWarnings} className="absolute top-16 left-16 z-10 max-w-[min(480px,calc(100%-32px))] border-[1.5px] border-dashed border-[var(--st-wait)] bg-[var(--paper)] p-12">
          <p className="text-[10px] font-medium text-[var(--st-wait)]">Missing links</p>
          <ul className="mt-8 flex flex-col gap-6">
            {warnings.map((warning) => (
              <li key={warning} className="body-caption text-[var(--color-text-secondary)]">{warning}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {variant === "c" && binIds.length > 0 ? (
        <button
          type="button"
          aria-pressed={showAllBins}
          onClick={() => setShowAllBins((on) => !on)}
          className="body-small absolute top-16 right-16 z-10 flex min-h-44 items-center gap-8 border-[1.5px] border-[var(--ink)] bg-[var(--paper)] px-12 font-medium text-[var(--ink)] hover:bg-[var(--clr-dark-purple-5)] md:min-h-36"
        >
          <span
            aria-hidden
            className={cn(
              "grid size-16 place-items-center border-[1.5px] border-[var(--ink)]",
              showAllBins && "bg-[var(--ink)]",
            )}
          >
            {showAllBins ? <CheckIcon size={10} weight="bold" color="var(--paper)" /> : null}
          </span>
          Show all bins
        </button>
      ) : null}

      {showsInferred ? (
        <p
          data-testid="flow-inferred-legend"
          className="body-caption pointer-events-none absolute right-16 bottom-16 z-10 flex max-w-[calc(100%-96px)] items-center gap-8 border border-[var(--clr-dark-purple-20)] bg-[var(--paper)] px-8 py-6 text-[var(--color-text-secondary)]"
        >
          <svg aria-hidden width={LEGEND_SAMPLE_WIDTH} height={LEGEND_SAMPLE_HEIGHT} className="shrink-0">
            <line
              x1={0}
              x2={LEGEND_SAMPLE_WIDTH}
              y1={LEGEND_SAMPLE_HEIGHT / 2}
              y2={LEGEND_SAMPLE_HEIGHT / 2}
              stroke="var(--ink)"
              strokeDasharray={FLOW_INFERRED_DASHARRAY}
            />
          </svg>
          Inferred from the feedstock bin&apos;s draw order
        </p>
      ) : null}

      <ReactFlow
        className={GRAPH_CANVAS_CLASS}
        nodes={displayNodes}
        edges={displayEdges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodeClick={(_, node) => openNode(node)}
        onKeyDown={(event) => {
          // Escape closes the peek, as it closes a sheet.
          if (event.key === "Escape" && peekNodeId) {
            onPaneClick?.();
            return;
          }
          if (event.key !== "Enter" && event.key !== " ") return;
          const nodeId = (event.target as HTMLElement).closest(".react-flow__node")?.getAttribute("data-id");
          const node = nodeId ? displayNodes.find((candidate) => candidate.id === nodeId) : undefined;
          if (!node || PASSIVE_TYPES.has(node.type ?? "")) return;
          event.preventDefault();
          openNode(node);
        }}
        onPaneClick={onPaneClick}
        onNodeMouseEnter={(_, node) => {
          if (!PASSIVE_TYPES.has(node.type ?? "")) setHoveredNodeId(node.id);
        }}
        onNodeMouseLeave={() => setHoveredNodeId(null)}
        proOptions={{ hideAttribution: true }}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable={false}
        minZoom={FLOW_MIN_ZOOM}
        maxZoom={FLOW_MAX_ZOOM}
      >
        <FrameFlow
          // Only records reframe the chart: bins appearing in C never move the view.
          nodeCount={displayNodes.filter((node) => node.type !== "binWaypoint").length}
          topInsetPx={warningsHeight > 0 ? WARNINGS_TOP_PX + warningsHeight + FLOW_NARROW_INSET_PX : FLOW_NARROW_INSET_PX}
        />
        <Background variant={BackgroundVariant.Dots} gap={GRAPH_DOTS.gap} size={GRAPH_DOTS.size} color={GRAPH_DOTS.color} />
        <Controls showInteractive={false} className={GRAPH_CONTROLS_CLASS} />
        {peekShown && peekNodeId && renderPeek ? (
          <NodeToolbar nodeId={peekDisplayId!} isVisible position={Position.Right} offset={PEEK_OFFSET}>
            <div className="hidden md:block">{renderPeek(peekNodeId)}</div>
          </NodeToolbar>
        ) : null}
      </ReactFlow>
      {peekNodeId && renderPeek ? (
        <div className="absolute inset-x-8 bottom-64 z-20 md:hidden">{renderPeek(peekNodeId)}</div>
      ) : null}
    </div>
  );
}
