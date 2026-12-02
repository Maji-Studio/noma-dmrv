/**
 * Flow chart layout with storage bins as waypoints (Kenji's pick B,
 * 2026-12-02). The record columns are laid out exactly as without bins
 * (`layoutFlow` over `collapseStorageBins`), moved apart by
 * `FLOW_WAYPOINT_STRETCH`, and each bin sits in the gap after the records
 * that filled it, at the mean height of its neighbours. Chips are then placed
 * so none covers a record, a waypoint or another chip. Pure, so it is unit
 * tested without a canvas; a lineage with no bin never comes here
 * (`chain-flow-graph.tsx` keeps `layoutFlow` and `placeEdgeLabels` for it).
 */
import type { Edge, Node } from "@xyflow/react";
import { isStorageBinNodeId } from "@/lib/chain-of-custody/bin-routes";
import { flowEdgeId } from "@/lib/chain-of-custody/lineage-mass-totals";
import {
  FLOW_COLUMN_PITCH,
  FLOW_NODE_BOX_WIDTH,
  FLOW_NODE_SIZE,
  FLOW_WAYPOINT_BOX_HEIGHT,
  FLOW_WAYPOINT_BOX_WIDTH,
  FLOW_WAYPOINT_PITCH,
  FLOW_WAYPOINT_SIZE,
  FLOW_WAYPOINT_STRETCH,
  FLOW_WAYPOINT_TAGGED_BOX_HEIGHT,
} from "./chain-constants";
import { computeEdgeShareLabels, mergeEdgeMass, type ChainEdgeBuildData } from "./chain-edge-mass";
import { collapseStorageBins } from "./chain-graph-bins";
import type { ChainNodeData, FlowGroupNodeData } from "./chain-node";
import { curvePointAtX, LABEL_PART_SEPARATOR, labelHeight } from "./flow-edge-geometry";
import { layoutFlow, type FlowLayout, type FlowLayoutOptions } from "./flow-layout";

/** The node type a waypoint renders as (`BinWaypointNode`). */
export const WAYPOINT_NODE_TYPE = "binWaypoint";
/** The word an Uncarbonized bin carries under its name. */
export const UNCARBONIZED_WORD = "Uncarbonized";

/** Mono 10px with 0.04em tracking (chain-node.tsx, chain-edge.tsx): px per character. */
const MONO_CHAR_WIDTH = 6.4;
/** A chip's horizontal padding and border (chain-edge.tsx: px-6, 1px border). */
const CHIP_PADDING_X = 14;
/** Space kept between a chip and anything it could cover. */
const CHIP_SPACING = 4;
/** Mark geometry (chain-node.tsx): label line height and its gap under the mark. */
const LABEL_LINE = 10;
const RECORD_LABEL_GAP = 6;
const WAYPOINT_LABEL_GAP = 2;
const RECORD_HALF = FLOW_NODE_SIZE / 2;
const WAYPOINT_HALF = FLOW_WAYPOINT_SIZE / 2;
/** Column centres closer than this are the same column. */
const SAME_X_TOLERANCE = 1;

export interface Point {
  x: number;
  y: number;
}

/** An axis-aligned box in graph coordinates. */
export interface Rect {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export interface WaypointLayout extends FlowLayout {
  /** Centre of every displayed record, group and waypoint mark. */
  centres: Map<string, Point>;
  /** Half the width of each displayed mark: where its edges start and end. */
  markHalf: Map<string, number>;
  /** What a chip must not cover: every mark and its label. */
  obstacles: Rect[];
  /** Centres of the record columns, left to right. */
  columnXs: number[];
}

/** Whether a bin record carries the Uncarbonized tag. */
export function isUncarbonizedBin(data: Pick<ChainNodeData, "bin">): boolean {
  return data.bin?.uncarbonized === true;
}

function textWidth(text: string): number {
  return text.length * MONO_CHAR_WIDTH;
}

/** A mono label's box, centred under a mark and no wider than the node box. */
function labelRect(centreX: number, top: number, text: string, maxWidth: number): Rect {
  const half = Math.min(textWidth(text), maxWidth) / 2;
  return { left: centreX - half, right: centreX + half, top, bottom: top + LABEL_LINE };
}

function markRect(centre: Point, half: number): Rect {
  return { left: centre.x - half, right: centre.x + half, top: centre.y - half, bottom: centre.y + half };
}

interface WantedWaypoint {
  node: Node;
  x: number;
  y: number;
  height: number;
}

/** Each bin half a stretched pitch after its upstream records (or before its downstream ones). */
function wantedWaypoints(binNodes: Node[], edges: Edge[], centres: Map<string, Point>): WantedWaypoint[] {
  const half = (FLOW_COLUMN_PITCH * FLOW_WAYPOINT_STRETCH) / 2;
  return binNodes.flatMap((bin) => {
    const upstream = edges.filter((graphEdge) => graphEdge.target === bin.id).flatMap((graphEdge) => centres.get(graphEdge.source) ?? []);
    const downstream = edges.filter((graphEdge) => graphEdge.source === bin.id).flatMap((graphEdge) => centres.get(graphEdge.target) ?? []);
    const around = [...upstream, ...downstream];
    if (around.length === 0) return [];
    const x = upstream.length
      ? Math.max(...upstream.map((point) => point.x)) + half
      : Math.min(...downstream.map((point) => point.x)) - half;
    const y = around.reduce((sum, point) => sum + point.y, 0) / around.length;
    const tagged = isUncarbonizedBin(bin.data as unknown as ChainNodeData);
    return [{ node: bin, x, y, height: tagged ? FLOW_WAYPOINT_TAGGED_BOX_HEIGHT : FLOW_WAYPOINT_BOX_HEIGHT }];
  });
}

/**
 * Waypoints sharing a gap keep their order by wanted height and are pushed
 * one `FLOW_WAYPOINT_PITCH` apart, then the stack shifts back onto where they
 * wanted to be (as `packColumn` does for records).
 */
function packGap(gap: WantedWaypoint[]): number[] {
  gap.sort((left, right) => left.y - right.y || left.node.id.localeCompare(right.node.id));
  const ys = gap.map((entry) => entry.y);
  for (let index = 1; index < ys.length; index += 1) {
    ys[index] = Math.max(ys[index]!, ys[index - 1]! + FLOW_WAYPOINT_PITCH);
  }
  const shift = gap.reduce((sum, entry, index) => sum + (entry.y - ys[index]!), 0) / gap.length;
  return ys.map((y) => y + shift);
}

function mergeParallelEdges(edges: Edge[], displayIdOf: (id: string) => string): { edges: Edge[]; merged: boolean } {
  const groups = new Map<string, Edge[]>();
  for (const graphEdge of edges) {
    const source = displayIdOf(graphEdge.source);
    const target = displayIdOf(graphEdge.target);
    if (source === target) continue;
    const id = flowEdgeId(source, target);
    groups.set(id, [...(groups.get(id) ?? []), { ...graphEdge, source, target }]);
  }
  let merged = false;
  const result = Array.from(groups, ([id, group]) => {
    const [first] = group;
    if (group.length > 1) merged = true;
    const data = group.length === 1
      ? { ...(first!.data as ChainEdgeBuildData) }
      : mergeEdgeMass(group.map((member) => member.data as ChainEdgeBuildData));
    return { ...first!, id, data };
  });
  return { edges: result, merged };
}

/**
 * Lays out a graph that holds storage bins: record columns as without bins,
 * stretched, and every bin as a waypoint in a gap. Every edge is drawn: hops
 * through a bin run record to waypoint to record.
 */
export function layoutFlowWithWaypoints(nodes: Node[], edges: Edge[], options: FlowLayoutOptions): WaypointLayout {
  const records = collapseStorageBins(nodes, edges);
  const base = layoutFlow(records.nodes, records.edges, options);
  const centres = new Map<string, Point>();
  const markHalf = new Map<string, number>();
  const obstacles: Rect[] = [];
  const columnXs: number[] = [];

  const stretched = base.nodes.map((node) => {
    const width = node.width ?? 0;
    const centreX = (node.position.x + width / 2) * FLOW_WAYPOINT_STRETCH;
    const moved = { ...node, position: { ...node.position, x: centreX - width / 2 } };
    if (node.type === "flowColumn") {
      columnXs.push(centreX);
      return moved;
    }
    const centre = { x: centreX, y: node.position.y + FLOW_NODE_SIZE / 2 };
    centres.set(node.id, centre);
    markHalf.set(node.id, RECORD_HALF);
    const text = node.type === "flowGroup"
      ? (node.data as unknown as FlowGroupNodeData).title
      : (node.data as unknown as ChainNodeData).shortCode;
    obstacles.push(markRect(centre, RECORD_HALF));
    obstacles.push(labelRect(centreX, node.position.y + FLOW_NODE_SIZE + RECORD_LABEL_GAP, text, FLOW_NODE_BOX_WIDTH));
    return moved;
  });
  columnXs.sort((left, right) => left - right);

  const { edges: displayEdges, merged } = mergeParallelEdges(edges, base.displayIdOf);
  if (merged) computeEdgeShareLabels(displayEdges);

  const binNodes = nodes.filter((node) => isStorageBinNodeId(node.id));
  const byGap = new Map<number, WantedWaypoint[]>();
  for (const entry of wantedWaypoints(binNodes, displayEdges, centres)) {
    const key = Math.round(entry.x);
    byGap.set(key, [...(byGap.get(key) ?? []), entry]);
  }
  const waypoints: Node[] = [];
  for (const gap of byGap.values()) {
    const ys = packGap(gap);
    gap.forEach((entry, index) => {
      const centre = { x: entry.x, y: ys[index]! };
      const data = entry.node.data as unknown as ChainNodeData;
      const tagged = isUncarbonizedBin(data);
      centres.set(entry.node.id, centre);
      markHalf.set(entry.node.id, WAYPOINT_HALF);
      const top = centre.y - FLOW_NODE_SIZE / 2;
      obstacles.push(markRect(centre, WAYPOINT_HALF));
      const nameTop = top + FLOW_NODE_SIZE + WAYPOINT_LABEL_GAP;
      obstacles.push(labelRect(centre.x, nameTop, data.shortCode, FLOW_WAYPOINT_BOX_WIDTH));
      if (tagged) {
        obstacles.push(labelRect(centre.x, nameTop + LABEL_LINE + WAYPOINT_LABEL_GAP, UNCARBONIZED_WORD, FLOW_WAYPOINT_BOX_WIDTH));
      }
      waypoints.push({
        ...entry.node,
        type: WAYPOINT_NODE_TYPE,
        ariaLabel: `${data.label} ${data.shortCode}${tagged ? `, ${UNCARBONIZED_WORD.toLowerCase()}` : ""}`,
        position: { x: centre.x - FLOW_WAYPOINT_BOX_WIDTH / 2, y: top },
        width: FLOW_WAYPOINT_BOX_WIDTH,
        height: entry.height,
      });
    });
  }

  return {
    nodes: [...stretched, ...waypoints],
    // A bin with no placed neighbour (none in practice) draws no dangling edge.
    edges: displayEdges.filter((graphEdge) => centres.has(graphEdge.source) && centres.has(graphEdge.target)),
    displayIdOf: base.displayIdOf,
    centres,
    markHalf,
    obstacles,
    columnXs,
  };
}

export interface WaypointChip {
  id: string;
  source: string;
  target: string;
  text: string;
}

/** A chip's width: its longest stacked line, padded (chain-edge.tsx). */
export function chipWidth(text: string): number {
  return Math.max(...text.split(LABEL_PART_SEPARATOR).map(textWidth)) + CHIP_PADDING_X;
}

/** The box a chip covers when centred on a point. */
export function chipRect(centre: Point, text: string): Rect {
  const width = chipWidth(text);
  const height = labelHeight(text);
  return { left: centre.x - width / 2, right: centre.x + width / 2, top: centre.y - height / 2, bottom: centre.y + height / 2 };
}

export function overlaps(left: Rect, right: Rect): boolean {
  return left.left < right.right && right.left < left.right && left.top < right.bottom && right.top < left.bottom;
}

function grow(rect: Rect, by: number): Rect {
  return { left: rect.left - by, right: rect.right + by, top: rect.top - by, bottom: rect.bottom + by };
}

/**
 * Where a chip's centre wants to be along x. Within one gap it sits in the
 * middle of the free run between its two marks (a waypoint's side counts its
 * label). An edge that crosses a column keeps the column rule of
 * `placeEdgeLabels`: a fan out of one mark labels each branch in the gap
 * before its target, any other edge in the gap after its source, so a chip
 * never sits on a column.
 */
function chipAnchorX(chip: WaypointChip, layout: WaypointLayout, fanOut: boolean): number {
  const source = layout.centres.get(chip.source)!;
  const target = layout.centres.get(chip.target)!;
  const side = (id: string) => (isStorageBinNodeId(id) ? FLOW_WAYPOINT_BOX_WIDTH / 2 : layout.markHalf.get(id) ?? RECORD_HALF);
  const crossed = layout.columnXs.filter(
    (x) => x > source.x + SAME_X_TOLERANCE && x < target.x - SAME_X_TOLERANCE,
  );
  if (crossed.length === 0) return (source.x + side(chip.source) + target.x - side(chip.target)) / 2;
  if (fanOut) return (crossed[crossed.length - 1]! + RECORD_HALF + target.x - side(chip.target)) / 2;
  return (source.x + side(chip.source) + crossed[0]! - RECORD_HALF) / 2;
}

/**
 * Chip centres for the lit edges of a waypoint layout. Each chip starts on
 * its own curve at its anchor x; then, top to bottom, it takes the nearest
 * height where it covers no mark, no label and no chip already placed.
 */
export function placeWaypointChips(chips: WaypointChip[], layout: WaypointLayout): Map<string, Point> {
  const outDegree = new Map<string, number>();
  for (const chip of chips) outDegree.set(chip.source, (outDegree.get(chip.source) ?? 0) + 1);
  const wanted = chips.flatMap((chip) => {
    const source = layout.centres.get(chip.source);
    const target = layout.centres.get(chip.target);
    if (!source || !target) return [];
    const x = chipAnchorX(chip, layout, (outDegree.get(chip.source) ?? 0) > 1);
    const sourceX = source.x + (layout.markHalf.get(chip.source) ?? RECORD_HALF);
    const targetX = target.x - (layout.markHalf.get(chip.target) ?? RECORD_HALF);
    const y = curvePointAtX(sourceX, source.y, targetX, target.y, x).y;
    return [{ id: chip.id, text: chip.text, x, y, width: chipWidth(chip.text), height: labelHeight(chip.text) }];
  });
  wanted.sort((left, right) => left.y - right.y || left.x - right.x || left.id.localeCompare(right.id));

  const taken = layout.obstacles.map((rect) => grow(rect, CHIP_SPACING));
  const placed = new Map<string, Point>();
  for (const chip of wanted) {
    const rectAt = (y: number): Rect => chipRect({ x: chip.x, y }, chip.text);
    const inColumn = taken.filter((rect) => rect.left < chip.x + chip.width / 2 && chip.x - chip.width / 2 < rect.right);
    const candidates = [
      chip.y,
      ...inColumn.flatMap((rect) => [rect.top - chip.height / 2, rect.bottom + chip.height / 2]),
    ].sort((left, right) => Math.abs(left - chip.y) - Math.abs(right - chip.y) || left - right);
    // The spot under the lowest box is always free, so a candidate always fits.
    const y = candidates.find((candidate) => !inColumn.some((rect) => overlaps(rect, rectAt(candidate))))!;
    placed.set(chip.id, { x: chip.x, y });
    taken.push(grow(rectAt(y), CHIP_SPACING));
  }
  return placed;
}
