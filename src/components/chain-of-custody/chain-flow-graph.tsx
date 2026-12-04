"use client";

import {
  Background,
  BackgroundVariant,
  Controls,
  ReactFlow,
  getNodesBounds,
  useReactFlow,
  useStore,
  type Edge,
  type Node,
  type NodeTypes,
} from "@xyflow/react";
import "@xyflow/react/dist/base.css";
import { useEffect, useState } from "react";
import {
  FLOW_FIT_PADDING,
  FLOW_INFERRED_DASHARRAY,
  FLOW_MAX_ZOOM,
  FLOW_MIN_ZOOM,
  FLOW_NARROW_CANVAS_PX,
  FLOW_NARROW_INSET_PX,
  FLOW_NARROW_ZOOM,
  FLOW_NODE_BOX_WIDTH,
  FLOW_NODE_SIZE,
  GRAPH_CANVAS_CLASS,
  GRAPH_CONTROLS_CLASS,
  GRAPH_DOTS,
  type LineageNodeKind,
} from "./chain-constants";
import { ChainEdge, type ChainEdgeData } from "./chain-edge";
import { isStorageBinNodeId } from "@/lib/chain-of-custody/bin-routes";
import { BinWaypointNode, ChainNode, FlowColumnNode, FlowGroupNode, type FlowGroupNodeData } from "./chain-node";
import { placeEdgeLabels } from "./flow-edge-geometry";
import { flowLighting, layoutFlow, type FlowLayout } from "./flow-layout";
import { framedNodes, layoutFlowWithWaypoints, placeWaypointChips, WAYPOINT_NODE_TYPE, type WaypointLayout } from "./flow-waypoint-layout";
import { reachableNodeIds } from "./use-chain-graph";

const nodeTypes: NodeTypes = {
  chainNode: ChainNode,
  flowGroup: FlowGroupNode,
  flowColumn: FlowColumnNode,
  [WAYPOINT_NODE_TYPE]: BinWaypointNode,
};

const edgeTypes = {
  chainEdge: ChainEdge,
};

// Keyboard focus rings the record's square (chain-node.tsx), not the wider
// box around its label, so the wrapper drops the browser ring.
const NODE_WRAPPER_CLASS = "focus-visible:outline-none";

const LEGEND_SAMPLE_WIDTH = 24;
/** The Missing links box's `top-16`; a phone chart starts below the box. */
const WARNINGS_TOP_PX = 16;
const LEGEND_SAMPLE_HEIGHT = 6;

/**
 * Frames the chart whenever the node set or the canvas size changes (a group
 * expanding or collapsing, a run filter, a resize). Every Flow node carries
 * its own width and height, so the bounds are known without waiting for
 * React Flow to measure the DOM. Bin waypoints are left out of the bounds, so
 * a chart frames at the same zoom with or without bins (they sit in the gaps
 * between record columns).
 */
/** Zoom and Fit: Fit frames the records and headers as the first framing does, never the waypoints. */
export function FlowControls({ nodes }: { nodes: readonly Node[] }) {
  return (
    <Controls
      showInteractive={false}
      className={GRAPH_CONTROLS_CLASS}
      fitViewOptions={{ nodes: framedNodes(nodes).map((node) => ({ id: node.id })), padding: FLOW_FIT_PADDING }}
    />
  );
}

function FrameFlow({ nodeCount, topInsetPx }: { nodeCount: number; topInsetPx: number }) {
  const { fitBounds, getNodes, setViewport } = useReactFlow();
  const canvasWidth = useStore((state) => state.width);
  const canvasHeight = useStore((state) => state.height);
  const narrow = canvasWidth < FLOW_NARROW_CANVAS_PX;

  // Imperative canvas sync with React Flow's viewport.
  useEffect(() => {
    if (nodeCount === 0 || canvasWidth === 0 || canvasHeight === 0) return;
    const bounds = getNodesBounds(framedNodes(getNodes()));
    if (!narrow) {
      void fitBounds(bounds, { padding: FLOW_FIT_PADDING });
      return;
    }
    void setViewport({
      x: FLOW_NARROW_INSET_PX - bounds.x * FLOW_NARROW_ZOOM,
      // From the top-left corner, so the column headers stay in view (below
      // the Missing links box when there is one).
      y: topInsetPx - bounds.y * FLOW_NARROW_ZOOM,
      zoom: FLOW_NARROW_ZOOM,
    });
  }, [fitBounds, getNodes, setViewport, narrow, canvasWidth, canvasHeight, nodeCount, topInsetPx]);

  return null;
}

export interface ChainFlowGraphProps {
  /** Every record, unpositioned (useChainGraph / useBatchChainGraph). */
  nodes: Node[];
  edges: Edge[];
  warnings: string[];
  /** Lit edges show mass (kg) or branch share (%). */
  labelMode: "kg" | "pct";
  /**
   * Persistent cross-surface focus (the shared selection's lineage). Lights
   * it and dims everything else. Hover focus takes precedence while the
   * pointer is over a record.
   */
  focusNodeIds?: Set<string> | null;
  /**
   * A record was opened: clicked, or Enter / Space on a focused record. Never
   * a column header or a group (a group expands instead).
   */
  onNodeClick: (node: Node) => void;
  /** A click on the empty canvas. */
  onPaneClick?: () => void;
}

/**
 * The Flow chart, for both the batch roll-up and one application's lineage:
 * records in columns by kind, small squares joined by curves. Storage bins
 * are waypoints on the links in the column gaps. Hovering or selecting a
 * record or a bin lights its lineage and dims the rest; a crowded column is
 * one stacked group until clicked.
 */
export function ChainFlowGraph({
  nodes,
  edges,
  warnings,
  labelMode,
  focusNodeIds,
  onNodeClick,
  onPaneClick,
}: ChainFlowGraphProps) {
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null);
  // The Missing links box's height, kept current as its text reflows, so the
  // phone framing can start the chart below it.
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
  // A lineage with no bin is laid out exactly as before bins were drawn.
  const waypointLayout: WaypointLayout | null = nodes.some((node) => isStorageBinNodeId(node.id))
    ? layoutFlowWithWaypoints(nodes, edges, layoutOptions)
    : null;
  const layout: FlowLayout = waypointLayout ?? layoutFlow(nodes, edges, layoutOptions);
  const selectedDisplayIds = new Set(
    nodes
      .filter((node) => (node.data as { highlighted?: boolean }).highlighted)
      .map((node) => layout.displayIdOf(node.id)),
  );
  const lit = flowLighting(layout, edges, hoveredNodeId, focusNodeIds, reachableNodeIds);

  const displayNodes = layout.nodes.map((node) => {
    if (node.type === "flowColumn") return node;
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
  // Chips are placed together so fans and converging edges never overlap.
  const chipEdges = layout.edges.flatMap((graphEdge) => {
    const text = labelText(graphEdge);
    // A lit edge only partly on the lineage draws lit but carries no chip.
    if (!lit?.chipEdgeIds.has(graphEdge.id) || !text) return [];
    return [{ id: graphEdge.id, source: graphEdge.source, target: graphEdge.target, text }];
  });
  const labels = waypointLayout ? placeWaypointChips(chipEdges, waypointLayout) : placeColumnChips(layout, chipEdges);
  // Lit edges draw on top: React Flow paints edges in array order.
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
    if (node.type === "flowColumn") return;
    if (node.type === "flowGroup") {
      setHoveredNodeId(null);
      setExpanded((node.data as unknown as FlowGroupNodeData).kind, true);
      return;
    }
    // A waypoint opens its bin like any record.
    onNodeClick(node.type === WAYPOINT_NODE_TYPE ? { ...node, type: "chainNode" } : node);
  };

  return (
    <div className="h-full w-full">
      {warnings.length > 0 ? (
        <div ref={measureWarnings} className="absolute top-16 left-16 z-10 max-w-[min(480px,calc(100%-32px))] border-[1.5px] border-dashed border-[var(--st-wait)] bg-[var(--paper)] p-12">
          <p className="text-[10px] font-medium text-[var(--st-wait)]">
            Missing links
          </p>
          <ul className="mt-8 flex flex-col gap-6">
            {warnings.map((warning) => (
              <li
                key={warning}
                className="body-caption text-[var(--color-text-secondary)]"
              >
                {warning}
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {showsInferred ? (
        <p
          data-testid="flow-inferred-legend"
          className="body-caption pointer-events-none absolute right-16 bottom-16 z-10 flex max-w-[calc(100%-96px)] items-center gap-8 border border-[var(--clr-dark-purple-20)] bg-[var(--paper)] px-8 py-6 text-[var(--color-text-secondary)]"
        >
          <svg
            aria-hidden
            width={LEGEND_SAMPLE_WIDTH}
            height={LEGEND_SAMPLE_HEIGHT}
            className="shrink-0"
          >
            <line
              x1={0}
              x2={LEGEND_SAMPLE_WIDTH}
              y1={LEGEND_SAMPLE_HEIGHT / 2}
              y2={LEGEND_SAMPLE_HEIGHT / 2}
              stroke="var(--ink)"
              strokeDasharray={FLOW_INFERRED_DASHARRAY}
            />
          </svg>
          Worked out from the feedstock bin&apos;s draw method
        </p>
      ) : null}

      <ReactFlow
        className={GRAPH_CANVAS_CLASS}
        nodes={displayNodes}
        edges={displayEdges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        onNodeClick={(_, node) => openNode(node)}
        // elementsSelectable is off, so React Flow ignores Enter and Space on
        // a focused node: open it here, as a click would.
        onKeyDown={(event) => {
          if (event.key !== "Enter" && event.key !== " ") return;
          const nodeId = (event.target as HTMLElement).closest(".react-flow__node")?.getAttribute("data-id");
          const node = nodeId ? displayNodes.find((candidate) => candidate.id === nodeId) : undefined;
          if (!node || node.type === "flowColumn") return;
          event.preventDefault();
          openNode(node);
        }}
        onPaneClick={onPaneClick}
        onNodeMouseEnter={(_, node) => {
          if (node.type !== "flowColumn") setHoveredNodeId(node.id);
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
          nodeCount={displayNodes.length}
          topInsetPx={
            warningsHeight > 0
              ? WARNINGS_TOP_PX + warningsHeight + FLOW_NARROW_INSET_PX
              : FLOW_NARROW_INSET_PX
          }
        />
        <Background
          variant={BackgroundVariant.Dots}
          gap={GRAPH_DOTS.gap}
          size={GRAPH_DOTS.size}
          color={GRAPH_DOTS.color}
        />
        <FlowControls nodes={displayNodes} />
      </ReactFlow>
    </div>
  );
}

/** Chips on a chart without bins: the column-gap rule of `placeEdgeLabels`. */
function placeColumnChips(
  layout: FlowLayout,
  chips: Array<{ id: string; source: string; target: string; text: string }>,
) {
  const centreOf = new Map(
    layout.nodes.map((node) => [
      node.id,
      { x: node.position.x + FLOW_NODE_BOX_WIDTH / 2, y: node.position.y + FLOW_NODE_SIZE / 2 },
    ]),
  );
  return placeEdgeLabels(
    chips.flatMap((chip) => {
      const source = centreOf.get(chip.source);
      const target = centreOf.get(chip.target);
      if (!source || !target) return [];
      return [{
        ...chip,
        sourceX: source.x + FLOW_NODE_SIZE / 2,
        sourceY: source.y,
        targetX: target.x - FLOW_NODE_SIZE / 2,
        targetY: target.y,
      }];
    }),
  );
}
