/**
 * PROTOTYPE layout for variants B and C: the record columns stay exactly
 * where the bin-free chart puts them (stretched a little so a gap holds a
 * waypoint and two chips), and each bin sits in the gap after the records
 * that filled it, at the mean height of its neighbours. C passes only the
 * bins it shows; a hop through a hidden bin stays a direct record edge.
 */
import type { Edge, Node } from "@xyflow/react";
import { flowEdgeId } from "@/lib/chain-of-custody/lineage-mass-totals";
import { isStorageBinNodeId } from "@/lib/chain-of-custody/bin-routes";
import { FLOW_COLUMN_PITCH, FLOW_NODE_SIZE } from "../chain-constants";
import { computeEdgeShareLabels, mergeEdgeMass, type ChainEdgeBuildData } from "../chain-edge-mass";
import { layoutFlow, type FlowLayout, type FlowLayoutOptions } from "../flow-layout";
import { curvePointAtX, labelHeight, type LabelledEdge } from "../flow-edge-geometry";

/** Columns move apart by this factor so a waypoint and a chip on each side fit a gap. */
export const WAYPOINT_STRETCH = 1.6;
export const WAYPOINT_BOX_WIDTH = 104;
export const WAYPOINT_BOX_HEIGHT = 48;
/** Waypoints in one gap stay at least this far apart. */
const WAYPOINT_PITCH = 56;
const LABEL_SPACING = 4;

function flowKeys(graphEdge: Edge): readonly string[] {
  return (graphEdge.data as { flowKeys?: readonly string[] } | undefined)?.flowKeys ?? [];
}

/**
 * The record-level edges to draw: the bin-free edges, except every hop a
 * shown bin carries, which goes through that bin instead.
 */
export function waypointRecordEdges(fullEdges: Edge[], restEdges: Edge[], shownBins: ReadonlySet<string>): Edge[] {
  const replaced = new Set<string>();
  const binEdges: Edge[] = [];
  for (const graphEdge of fullEdges) {
    const binEnd = isStorageBinNodeId(graphEdge.source) ? graphEdge.source : isStorageBinNodeId(graphEdge.target) ? graphEdge.target : null;
    if (!binEnd || !shownBins.has(binEnd)) continue;
    binEdges.push(graphEdge);
    if (graphEdge.source !== binEnd) continue;
    for (const key of flowKeys(graphEdge)) {
      const [from, to] = key.split(">");
      if (from && to) replaced.add(flowEdgeId(from, to));
    }
  }
  return [...restEdges.filter((graphEdge) => !replaced.has(graphEdge.id)), ...binEdges];
}

export interface WaypointLayout extends FlowLayout {
  /** Centre of every displayed node, for chip placement. */
  centres: Map<string, { x: number; y: number }>;
}

export function layoutWaypoints(
  restNodes: Node[],
  restEdges: Edge[],
  binNodes: Node[],
  recordEdges: Edge[],
  options: FlowLayoutOptions,
): WaypointLayout {
  const base = layoutFlow(restNodes, restEdges, options);
  const centres = new Map<string, { x: number; y: number }>();
  const stretched = base.nodes.map((node) => {
    const width = node.width ?? 0;
    const centreX = (node.position.x + width / 2) * WAYPOINT_STRETCH;
    if (node.type !== "flowColumn") centres.set(node.id, { x: centreX, y: node.position.y + FLOW_NODE_SIZE / 2 });
    return { ...node, position: { ...node.position, x: centreX - width / 2 } };
  });
  const { displayIdOf } = base;

  // Remap record ends onto groups, merge parallel edges, as the column layout does.
  const merged = new Map<string, Edge[]>();
  for (const graphEdge of recordEdges) {
    const source = displayIdOf(graphEdge.source);
    const target = displayIdOf(graphEdge.target);
    if (source === target) continue;
    const id = flowEdgeId(source, target);
    merged.set(id, [...(merged.get(id) ?? []), { ...graphEdge, source, target }]);
  }
  const edges: Edge[] = Array.from(merged, ([id, group]) => {
    const [first] = group;
    const data = group.length === 1 ? { ...(first!.data as ChainEdgeBuildData) } : mergeEdgeMass(group.map((member) => member.data as ChainEdgeBuildData));
    return { ...first!, id, data };
  });
  computeEdgeShareLabels(edges);

  // Each bin half a (stretched) pitch after its upstream records, at their mean height.
  const half = (FLOW_COLUMN_PITCH * WAYPOINT_STRETCH) / 2;
  const wanted = binNodes.flatMap((bin) => {
    const upstream = edges.filter((graphEdge) => graphEdge.target === bin.id).flatMap((graphEdge) => centres.get(graphEdge.source) ?? []);
    const downstream = edges.filter((graphEdge) => graphEdge.source === bin.id).flatMap((graphEdge) => centres.get(graphEdge.target) ?? []);
    const around = [...upstream, ...downstream];
    if (around.length === 0) return [];
    const x = upstream.length ? Math.max(...upstream.map((point) => point.x)) + half : Math.min(...downstream.map((point) => point.x)) - half;
    const y = around.reduce((sum, point) => sum + point.y, 0) / around.length;
    return [{ bin, x, y }];
  });
  const byGap = new Map<number, typeof wanted>();
  for (const entry of wanted) byGap.set(Math.round(entry.x), [...(byGap.get(Math.round(entry.x)) ?? []), entry]);
  const waypoints: Node[] = [];
  for (const gap of byGap.values()) {
    gap.sort((left, right) => left.y - right.y || left.bin.id.localeCompare(right.bin.id));
    const ys = gap.map((entry) => entry.y);
    for (let index = 1; index < ys.length; index += 1) ys[index] = Math.max(ys[index]!, ys[index - 1]! + WAYPOINT_PITCH);
    const shift = gap.reduce((sum, entry, index) => sum + (entry.y - ys[index]!), 0) / gap.length;
    gap.forEach((entry, index) => {
      const y = ys[index]! + shift;
      centres.set(entry.bin.id, { x: entry.x, y });
      waypoints.push({
        ...entry.bin,
        type: "binWaypoint",
        position: { x: entry.x - WAYPOINT_BOX_WIDTH / 2, y: y - FLOW_NODE_SIZE / 2 },
        width: WAYPOINT_BOX_WIDTH,
        height: WAYPOINT_BOX_HEIGHT,
      });
    });
  }
  const placed = new Set([...centres.keys()]);
  return {
    nodes: [...stretched, ...waypoints],
    edges: edges.filter((graphEdge) => placed.has(graphEdge.source) && placed.has(graphEdge.target)),
    displayIdOf,
    centres,
  };
}

/**
 * Chips at the middle of each edge (a gap with a waypoint has two short
 * edges), pushed apart vertically where they share a gap.
 */
export function placeMidpointLabels(edges: LabelledEdge[]): Map<string, { x: number; y: number }> {
  const wanted = edges.map((graphEdge) => {
    const x = (graphEdge.sourceX + graphEdge.targetX) / 2;
    const point = curvePointAtX(graphEdge.sourceX, graphEdge.sourceY, graphEdge.targetX, graphEdge.targetY, x);
    return { id: graphEdge.id, x, y: point.y, height: labelHeight(graphEdge.text) };
  });
  const gaps = new Map<number, typeof wanted>();
  for (const chip of wanted) gaps.set(Math.round(chip.x / 8), [...(gaps.get(Math.round(chip.x / 8)) ?? []), chip]);
  const placed = new Map<string, { x: number; y: number }>();
  for (const gap of gaps.values()) {
    gap.sort((left, right) => left.y - right.y || left.id.localeCompare(right.id));
    const ys = gap.map((chip) => chip.y);
    for (let index = 1; index < gap.length; index += 1) {
      ys[index] = Math.max(ys[index]!, ys[index - 1]! + (gap[index - 1]!.height + gap[index]!.height) / 2 + LABEL_SPACING);
    }
    const shift = gap.reduce((sum, chip, index) => sum + (chip.y - ys[index]!), 0) / gap.length;
    gap.forEach((chip, index) => placed.set(chip.id, { x: chip.x, y: ys[index]! + shift }));
  }
  return placed;
}

