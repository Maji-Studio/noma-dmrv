/**
 * Flow chart layout with storage bins as waypoints (Kenji's pick B,
 * 2026-12-02). The record columns are laid out exactly as without bins
 * (`layoutFlow` over `collapseStorageBins`): same pitch, same positions, same
 * fitted scale. Each bin sits in the middle of the gap after the records that
 * filled it, at the mean height of its neighbours, moved off any row its
 * links must cross so they never run through a record. Chips are then placed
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
  FLOW_ROW_PITCH,
  FLOW_WAYPOINT_BOX_HEIGHT,
  FLOW_WAYPOINT_BOX_WIDTH,
  FLOW_WAYPOINT_PITCH,
  FLOW_WAYPOINT_SIZE,
  FLOW_WAYPOINT_TAGGED_BOX_HEIGHT,
} from "./chain-constants";
import { computeEdgeShareLabels, mergeEdgeMass, type ChainEdgeBuildData } from "./chain-edge-mass";
import { collapseStorageBins } from "./chain-graph-bins";
import type { ChainNodeData, FlowGroupNodeData } from "./chain-node";
import { edgePointAtX, LABEL_PART_SEPARATOR, labelHeight, type EdgeBend } from "./flow-edge-geometry";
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
/** Half the band a link's lane keeps clear of a skipped column's records: half the lit stroke plus spacing. */
const LANE_CLEARANCE = CHIP_SPACING + 2;
/**
 * A chip further than this from its own line reads as another link's: half a
 * row pitch plus half a mark. Past it, a link into a waypoint whose links out
 * already carry a chip gives up its chip (one chip per hop in a crowded gap).
 */
const MAX_CHIP_SHIFT = FLOW_ROW_PITCH / 2 + FLOW_NODE_SIZE / 2;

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

/** Record columns crossed strictly between two x positions. */
function crossedColumns(columnXs: number[], fromX: number, toX: number): number[] {
  const [low, high] = fromX < toX ? [fromX, toX] : [toX, fromX];
  return columnXs.filter((x) => x > low + SAME_X_TOLERANCE && x < high - SAME_X_TOLERANCE);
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

/** Each bin in the middle of the gap after its upstream records (or before its downstream ones). */
function wantedWaypoints(binNodes: Node[], edges: Edge[], centres: Map<string, Point>): WantedWaypoint[] {
  const half = FLOW_COLUMN_PITCH / 2;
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

/**
 * The height nearest `y` at which a waypoint's lane crosses the given columns
 * clear of their records and labels, so a link that skips a column (a product
 * bin's link to a delivery past the orders) never runs through a record.
 */
function clearLane(y: number, crossed: number[], columnObstacles: Map<number, Rect[]>): number {
  const blocking = crossed.flatMap((x) => columnObstacles.get(x) ?? []);
  const blocks = (candidate: number) =>
    blocking.some((rect) => candidate + LANE_CLEARANCE > rect.top && candidate - LANE_CLEARANCE < rect.bottom);
  const candidates = [y, ...blocking.flatMap((rect) => [rect.top - LANE_CLEARANCE, rect.bottom + LANE_CLEARANCE])]
    .sort((left, right) => Math.abs(left - y) - Math.abs(right - y) || left - right);
  return candidates.find((candidate) => !blocks(candidate)) ?? y;
}

/** The columns each waypoint's links skip, to keep its lane clear of. */
function laneColumns(binId: string, x: number, edges: Edge[], centres: Map<string, Point>, columnXs: number[]): number[] {
  return edges.flatMap((graphEdge) => {
    const otherId = graphEdge.source === binId ? graphEdge.target : graphEdge.target === binId ? graphEdge.source : null;
    const other = otherId ? centres.get(otherId) : undefined;
    return other ? crossedColumns(columnXs, x, other.x) : [];
  });
}

/**
 * A link between a waypoint and a record that skips a column runs level on
 * the waypoint's (cleared) lane past the skipped columns and bends in the gap
 * next to the record.
 */
function bendOf(graphEdge: Edge, centres: Map<string, Point>, markHalf: Map<string, number>, columnXs: number[]): EdgeBend | null {
  const source = centres.get(graphEdge.source);
  const target = centres.get(graphEdge.target);
  if (!source || !target) return null;
  const crossed = crossedColumns(columnXs, source.x, target.x);
  if (crossed.length === 0) return null;
  const boxHalf = FLOW_NODE_BOX_WIDTH / 2;
  if (isStorageBinNodeId(graphEdge.source)) {
    return { fromX: crossed[crossed.length - 1]! + boxHalf, toX: target.x - (markHalf.get(graphEdge.target) ?? RECORD_HALF) };
  }
  if (isStorageBinNodeId(graphEdge.target)) {
    return { fromX: source.x + (markHalf.get(graphEdge.source) ?? RECORD_HALF), toX: crossed[0]! - boxHalf };
  }
  return null;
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
 * Lays out a graph that holds storage bins: record columns exactly as without
 * bins, and every bin as a waypoint in a gap. Every edge is drawn: hops
 * through a bin run record to waypoint to record.
 */
export function layoutFlowWithWaypoints(nodes: Node[], edges: Edge[], options: FlowLayoutOptions): WaypointLayout {
  const records = collapseStorageBins(nodes, edges);
  const base = layoutFlow(records.nodes, records.edges, options);
  const centres = new Map<string, Point>();
  const markHalf = new Map<string, number>();
  const obstacles: Rect[] = [];
  const columnXs: number[] = [];

  const columnObstacles = new Map<number, Rect[]>();
  for (const node of base.nodes) {
    const width = node.width ?? 0;
    const centreX = node.position.x + width / 2;
    if (node.type === "flowColumn") {
      columnXs.push(centreX);
      continue;
    }
    const centre = { x: centreX, y: node.position.y + FLOW_NODE_SIZE / 2 };
    centres.set(node.id, centre);
    markHalf.set(node.id, RECORD_HALF);
    const text = node.type === "flowGroup"
      ? (node.data as unknown as FlowGroupNodeData).title
      : (node.data as unknown as ChainNodeData).shortCode;
    const rects = [
      markRect(centre, RECORD_HALF),
      labelRect(centreX, node.position.y + FLOW_NODE_SIZE + RECORD_LABEL_GAP, text, FLOW_NODE_BOX_WIDTH),
    ];
    obstacles.push(...rects);
    const key = Math.round(centreX);
    columnObstacles.set(key, [...(columnObstacles.get(key) ?? []), ...rects]);
  }
  columnXs.sort((left, right) => left - right);
  const columnKeyed = columnXs.map((x) => Math.round(x));

  const { edges: displayEdges, merged } = mergeParallelEdges(edges, base.displayIdOf);
  if (merged) computeEdgeShareLabels(displayEdges);

  const binNodes = nodes.filter((node) => isStorageBinNodeId(node.id));
  const byGap = new Map<number, WantedWaypoint[]>();
  for (const entry of wantedWaypoints(binNodes, displayEdges, centres)) {
    entry.y = clearLane(entry.y, laneColumns(entry.node.id, entry.x, displayEdges, centres, columnKeyed), columnObstacles);
    const key = Math.round(entry.x);
    byGap.set(key, [...(byGap.get(key) ?? []), entry]);
  }
  const waypoints: Node[] = [];
  for (const gap of byGap.values()) {
    const ys = packGap(gap);
    gap.forEach((entry, index) => {
      const y = clearLane(ys[index]!, laneColumns(entry.node.id, entry.x, displayEdges, centres, columnKeyed), columnObstacles);
      const centre = { x: entry.x, y };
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

  const routed = displayEdges.map((graphEdge) => {
    const bend = bendOf(graphEdge, centres, markHalf, columnXs);
    return bend ? { ...graphEdge, data: { ...(graphEdge.data as ChainEdgeBuildData), bend } } : graphEdge;
  });

  return {
    nodes: [...base.nodes, ...waypoints],
    // A bin with no placed neighbour (none in practice) draws no dangling edge.
    edges: routed.filter((graphEdge) => centres.has(graphEdge.source) && centres.has(graphEdge.target)),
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
 * Where a chip's centre wants to be along x. A link bent past a skipped
 * column carries its chip in the middle of its bend. Within one gap a chip
 * sits in the middle of the run between its two marks. Any other link that
 * crosses a column keeps the column rule of `placeEdgeLabels`: a fan out of
 * one mark labels each branch in the gap before its target, any other link in
 * the gap after its source, so a chip never sits on a column.
 */
function chipAnchorX(chip: WaypointChip, layout: WaypointLayout, fanOut: boolean, bend: EdgeBend | undefined): number {
  if (bend) return (bend.fromX + bend.toX) / 2;
  const source = layout.centres.get(chip.source)!;
  const target = layout.centres.get(chip.target)!;
  const side = (id: string) => layout.markHalf.get(id) ?? RECORD_HALF;
  const crossed = crossedColumns(layout.columnXs, source.x, target.x);
  if (crossed.length === 0) return (source.x + side(chip.source) + target.x - side(chip.target)) / 2;
  if (fanOut) return (crossed[crossed.length - 1]! + RECORD_HALF + target.x - side(chip.target)) / 2;
  return (source.x + side(chip.source) + crossed[0]! - RECORD_HALF) / 2;
}

interface WantedChip {
  id: string;
  text: string;
  x: number;
  y: number;
  width: number;
  /** The waypoint this link runs into, if any. */
  into: string | null;
}

/**
 * Chip centres for the lit edges of a waypoint layout. Each chip starts on
 * its own line at its anchor x and, top to bottom, takes the nearest height
 * where it covers no mark, no label and no chip already placed. Links into a
 * waypoint go last: where a gap cannot hold a waypoint, its name and a chip
 * each side within `MAX_CHIP_SHIFT` of their lines, the link in gives up its
 * chip and the hop keeps one, on the waypoint's way out. A chip that is the
 * only one for its waypoint is always placed.
 */
export function placeWaypointChips(chips: WaypointChip[], layout: WaypointLayout): Map<string, Point> {
  const outDegree = new Map<string, number>();
  for (const chip of chips) outDegree.set(chip.source, (outDegree.get(chip.source) ?? 0) + 1);
  const bendOfEdge = new Map(layout.edges.map((graphEdge) => [graphEdge.id, (graphEdge.data as { bend?: EdgeBend } | undefined)?.bend]));
  const wanted: WantedChip[] = chips.flatMap((chip) => {
    const source = layout.centres.get(chip.source);
    const target = layout.centres.get(chip.target);
    if (!source || !target) return [];
    const bend = bendOfEdge.get(chip.id);
    const x = chipAnchorX(chip, layout, (outDegree.get(chip.source) ?? 0) > 1, bend);
    const sourceX = source.x + (layout.markHalf.get(chip.source) ?? RECORD_HALF);
    const targetX = target.x - (layout.markHalf.get(chip.target) ?? RECORD_HALF);
    const y = edgePointAtX(sourceX, source.y, targetX, target.y, x, bend).y;
    return [{ id: chip.id, text: chip.text, x, y, width: chipWidth(chip.text), into: isStorageBinNodeId(chip.target) ? chip.target : null }];
  });
  const topDown = (left: WantedChip, right: WantedChip) => left.y - right.y || left.x - right.x || left.id.localeCompare(right.id);
  const ordered = [
    ...wanted.filter((chip) => chip.into === null).sort(topDown),
    ...wanted.filter((chip) => chip.into !== null).sort(topDown),
  ];

  const taken = layout.obstacles.map((rect) => grow(rect, CHIP_SPACING));
  const placed = new Map<string, Point>();
  const labelledOut = new Set<string>();
  for (const chip of ordered) {
    const rectAt = (y: number): Rect => chipRect({ x: chip.x, y }, chip.text);
    const inColumn = taken.filter((rect) => rect.left < chip.x + chip.width / 2 && chip.x - chip.width / 2 < rect.right);
    const height = labelHeight(chip.text);
    const candidates = [
      chip.y,
      ...inColumn.flatMap((rect) => [rect.top - height / 2, rect.bottom + height / 2]),
    ].sort((left, right) => Math.abs(left - chip.y) - Math.abs(right - chip.y) || left - right);
    // The spot under the lowest box is always free, so a candidate always fits.
    const y = candidates.find((candidate) => !inColumn.some((rect) => overlaps(rect, rectAt(candidate))))!;
    if (chip.into && Math.abs(y - chip.y) > MAX_CHIP_SHIFT && labelledOut.has(chip.into)) continue;
    placed.set(chip.id, { x: chip.x, y });
    taken.push(grow(rectAt(y), CHIP_SPACING));
    const source = chips.find((candidate) => candidate.id === chip.id)!.source;
    if (isStorageBinNodeId(source)) labelledOut.add(source);
  }
  return placed;
}
