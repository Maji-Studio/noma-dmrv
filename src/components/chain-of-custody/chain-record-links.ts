/**
 * What the record sheet says about a Flow record, worked out from the graph
 * it sits on: its key figure (wet first), the rows left for Details, a bin's
 * flow rows, and its "Came from" / "Went to" neighbours with the mass each
 * link moved. Pure, so the sheet's content is unit tested without a DOM.
 */
import type { Edge, Node } from "@xyflow/react";
import { formatMassKg } from "@/lib/format-utils";
import { formatWetDryMass } from "@/lib/mass-moisture";
import { STORAGE_BIN_KINDS, type LineageNodeKind } from "./chain-constants";
import type { ChainEdgeBuildData, EdgeMassBasis } from "./chain-edge-mass";
import { BIN_FLOW_ROW_LABELS, BIN_STOCK_ROW_LABEL } from "./chain-graph-bins";
import type { ChainNodeData } from "./chain-node";
import { splitWetDry } from "./map/trace-model";
import type { LineageDetailRow } from "./use-chain-graph";

/** Kinds whose quantity has no dry mass to record (an order asks for wet kg). */
const WET_ONLY_FIGURE_KINDS: ReadonlySet<LineageNodeKind> = new Set(["order"]);
/** A feedstock intake's figure: the wet kg its runs drew (dry is never recorded on the lane). */
const FEEDSTOCK_FIGURE_LABEL = "Wet drawn into runs";
/** The reactor's link carries no mass: it names the equipment instead. */
export const REACTOR_LINK_TEXT = "Reactor used";

export const isBinKind = (kind: LineageNodeKind) => STORAGE_BIN_KINDS.has(kind);

export interface RecordLink {
  nodeId: string;
  data: ChainNodeData;
  wetKg: number | null;
  dryKg: number | null;
  inferred: boolean;
  basis: EdgeMassBasis | null;
  /** Reactor link: equipment, no mass. */
  equipment: boolean;
  /** Feedstock lane: wet kg only. */
  wetOnly: boolean;
  /** An applied share out of a biochar bin: dry biochar only. */
  dryOnly: boolean;
}

export interface RecordLinks {
  from: RecordLink[];
  to: RecordLink[];
}

const byShortCode = (left: RecordLink, right: RecordLink) =>
  left.data.shortCode.localeCompare(right.data.shortCode, undefined, { numeric: true });

/** The record's neighbours on the graph, each with what its link moved, sorted by code. */
export function recordLinks(nodeId: string, nodes: Node[], edges: Edge[]): RecordLinks {
  const byId = new Map(nodes.map((node) => [node.id, node.data as unknown as ChainNodeData]));
  const self = byId.get(nodeId);
  const link = (graphEdge: Edge, otherId: string): RecordLink[] => {
    const other = byId.get(otherId);
    if (!other || !self) return [];
    const data = graphEdge.data as ChainEdgeBuildData | undefined;
    const feedstockLane = other.kind === "feedstock" || self.kind === "feedstock";
    return [{
      nodeId: otherId,
      data: other,
      wetKg: data?.wetKg ?? null,
      dryKg: data?.dryKg ?? null,
      inferred: data?.inferred === true,
      basis: data?.massBasis ?? null,
      equipment: data?.variant === "equipment",
      wetOnly: data?.wetOnly === true || feedstockLane,
      dryOnly: data?.dryOnly === true,
    }];
  };
  return {
    from: edges.filter((graphEdge) => graphEdge.target === nodeId).flatMap((graphEdge) => link(graphEdge, graphEdge.source)).sort(byShortCode),
    to: edges.filter((graphEdge) => graphEdge.source === nodeId).flatMap((graphEdge) => link(graphEdge, graphEdge.target)).sort(byShortCode),
  };
}

/**
 * "1,000 kg wet · 900 kg dry", wet first. A side the lane never records, or
 * a figure the link does not hold, is left out: the figure is derived, and
 * the records at both ends show their own gaps.
 */
export function linkMassText(link: Pick<RecordLink, "wetKg" | "dryKg" | "wetOnly" | "dryOnly">): string | null {
  const wet = link.dryOnly || link.wetKg == null ? null : `${formatMassKg(link.wetKg, { digits: 0 })} wet`;
  const dry = link.wetOnly || link.dryKg == null ? null : `${formatMassKg(link.dryKg, { digits: 0 })} dry`;
  return [wet, dry].filter(Boolean).join(" · ") || null;
}

/**
 * What a link out of a bin measures, so applied shares and recorded draws or
 * shipments read as different things and are never summed.
 */
export function binOutWord(binKind: LineageNodeKind, basis: EdgeMassBasis | null): "Drawn" | "Applied" | "Shipped" {
  if (binKind === "feedstockBin") return "Drawn";
  if (basis === "applied") return "Applied";
  return binKind === "productBin" ? "Shipped" : "Drawn";
}

/** The figure on a neighbour row; a link out of a bin names what it measures. */
export function linkFigure(recordKind: LineageNodeKind, link: RecordLink, direction: "from" | "to"): string | null {
  if (link.equipment) return REACTOR_LINK_TEXT;
  const mass = linkMassText(link);
  if (!mass) return null;
  if (direction === "to" && isBinKind(recordKind)) return `${binOutWord(recordKind, link.basis)} ${mass}`;
  if (direction === "from" && isBinKind(link.data.kind)) return `${binOutWord(link.data.kind, link.basis)} ${mass}`;
  return mass;
}

export interface KeyFigure {
  label: string;
  wet: string;
  /** Null for a kind that records no dry mass. */
  dry: string | null;
  /** The detail row it came from, left out of Details. */
  rowIndex: number;
}

/** The record's lead figure: its first wet and dry pair (a feedstock intake: its wet allocation). */
export function keyFigure(data: Pick<ChainNodeData, "kind" | "details">): KeyFigure | null {
  const rows = data.details;
  const pairIndex = rows.findIndex((row) => splitWetDry(row.value) !== null);
  if (pairIndex >= 0) {
    const row = rows[pairIndex]!;
    const pair = splitWetDry(row.value)!;
    return { label: row.label, wet: pair.wet, dry: WET_ONLY_FIGURE_KINDS.has(data.kind) ? null : pair.dry, rowIndex: pairIndex };
  }
  if (data.kind === "feedstock") {
    const index = rows.findIndex((row) => row.label === FEEDSTOCK_FIGURE_LABEL);
    if (index >= 0) return { label: rows[index]!.label, wet: rows[index]!.value, dry: null, rowIndex: index };
  }
  return null;
}

/** What a bin moved for this lineage: put in, applied, drawn, shipped, one row each. */
export function binFlowRows(data: Pick<ChainNodeData, "details">): LineageDetailRow[] {
  return data.details.filter((row) => BIN_FLOW_ROW_LABELS.has(row.label));
}

/** The wet and dry pair all of one side's links moved, as a detail row would print it; null when any link lacks a figure. */
function linksTotalText(links: RecordLink[]): string | null {
  if (links.length === 0 || links.some((link) => link.equipment || link.wetKg == null || link.dryKg == null)) return null;
  return formatWetDryMass({
    wetKg: links.reduce((sum, link) => sum + (link.wetKg ?? 0), 0),
    dryKg: links.reduce((sum, link) => sum + (link.dryKg ?? 0), 0),
  });
}

/**
 * The rows left for Details once the key figure, a bin's stock and flow rows
 * and its code (under the title) have their own place. A fact is said once:
 * a row that repeats the title, or a mass that "Came from" or "Went to"
 * already totals, is left out. A bin named after what it holds says it once,
 * in its title.
 */
export function detailRows(
  data: Pick<ChainNodeData, "kind" | "details" | "bin" | "shortCode">,
  figure: KeyFigure | null,
  links?: RecordLinks,
): LineageDetailRow[] {
  const title = data.bin ? data.bin.name : data.shortCode;
  const repeats = new Set([linksTotalText(links?.from ?? []), linksTotalText(links?.to ?? [])].filter((text): text is string => text !== null));
  return data.details.filter((row, index) => {
    if (figure && index === figure.rowIndex) return false;
    if (row.value === title || repeats.has(row.value)) return false;
    if (!data.bin) return true;
    if (row.label === BIN_STOCK_ROW_LABEL || BIN_FLOW_ROW_LABELS.has(row.label)) return false;
    return row.label !== "Code";
  });
}
