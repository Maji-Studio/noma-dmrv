/**
 * What the record sheet says about a Flow record, worked out from the graph
 * it sits on: its key figure (wet first), the rows left for Details, a bin's
 * flow rows, and its "Came from" / "Went to" neighbours with the mass each
 * link moved. Pure, so the sheet's content is unit tested without a DOM.
 */
import type { Edge, Node } from "@xyflow/react";
import { recordHref } from "@/lib/record-links";
import { formatVisibleMassKg } from "@/lib/format-utils";
import { recordKindOf, STORAGE_BIN_KINDS, type LineageNodeKind } from "./chain-constants";
import type { ChainEdgeBuildData, EdgeMassBasis } from "./chain-edge-mass";
import { BIN_FLOW_ROW_LABELS, BIN_STOCK_ROW_LABEL } from "./chain-graph-bins";
import type { ChainNodeData } from "./chain-node";
import { splitWetDry } from "./map/trace-model";
import type { LineageDetailRow, RowMass } from "./use-chain-graph";

/** Kinds whose quantity has no dry mass to record (an order asks for wet kg). */
const WET_ONLY_FIGURE_KINDS: ReadonlySet<LineageNodeKind> = new Set(["order"]);
/** A feedstock intake's figure: the wet kg its runs drew (dry is never recorded on the lane). */
const FEEDSTOCK_FIGURE_LABEL = "Wet drawn into runs";
/** Two figures this close are the same stored mass (`MASS_KG_STORAGE_DECIMALS`). */
const SAME_MASS_KG = 0.0005;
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
  /** An applied bin link's recorded draw or shipment, kept beside it (bin-routes.ts). */
  recorded: { wetKg: number | null; dryKg: number | null } | null;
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
      recorded: data && data.recordedWetKg !== undefined
        ? { wetKg: data.recordedWetKg ?? null, dryKg: data.recordedDryKg ?? null }
        : null,
    }];
  };
  return {
    from: edges.filter((graphEdge) => graphEdge.target === nodeId).flatMap((graphEdge) => link(graphEdge, graphEdge.source)).sort(byShortCode),
    to: edges.filter((graphEdge) => graphEdge.source === nodeId).flatMap((graphEdge) => link(graphEdge, graphEdge.target)).sort(byShortCode),
  };
}

/**
 * "1,000 kg wet · 900 kg dry", wet first, at the first precision that keeps a
 * movement visible (never "0 kg" for a positive one). A side the lane never
 * records, or a figure the link does not hold, is left out: the figure is
 * derived, and the records at both ends show their own gaps.
 */
export function linkMassText(link: Pick<RecordLink, "wetKg" | "dryKg" | "wetOnly" | "dryOnly">): string | null {
  const wet = link.dryOnly || link.wetKg == null ? null : `${formatVisibleMassKg(link.wetKg)} wet`;
  const dry = link.wetOnly || link.dryKg == null ? null : `${formatVisibleMassKg(link.dryKg)} dry`;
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

/**
 * The figure on a neighbour row; a link out of a bin names what it measures.
 * A product applied in part shows its applied share and, after it, what was
 * recorded drawn or shipped on the same link ("Applied 90 kg dry, drawn
 * 300 kg wet · 270 kg dry"), never one sum.
 */
export function linkFigure(recordKind: LineageNodeKind, link: RecordLink, direction: "from" | "to"): string | null {
  if (link.equipment) return REACTOR_LINK_TEXT;
  const mass = linkMassText(link);
  const binKind = direction === "to" && isBinKind(recordKind) ? recordKind
    : direction === "from" && isBinKind(link.data.kind) ? link.data.kind
    : null;
  if (!binKind) return mass;
  // The applied share and the recorded draw or shipment are built apart and
  // joined as far as each is known: an unknown applied share never hides a
  // recorded figure.
  const recorded = link.recorded
    ? linkMassText({ wetKg: link.recorded.wetKg, dryKg: link.recorded.dryKg, wetOnly: false, dryOnly: false })
    : null;
  const parts = [
    mass ? `${binOutWord(binKind, link.basis)} ${mass}` : null,
    recorded ? `${binOutWord(binKind, "recorded")} ${recorded}` : null,
  ].filter((part): part is string => part != null);
  if (parts.length === 0) return null;
  return [parts[0], ...parts.slice(1).map((part) => part.charAt(0).toLowerCase() + part.slice(1))].join(", ");
}

export interface KeyFigure {
  label: string;
  wet: string;
  /** Null for a kind that records no dry mass. */
  dry: string | null;
  /** The detail row it came from, left out of Details. */
  rowIndex: number;
  /** The figures behind it, when the row carries them (`RowMass`). */
  mass: RowMass | null;
}

/** The record's lead figure: its first wet and dry pair (a feedstock intake: its wet allocation). */
export function keyFigure(data: Pick<ChainNodeData, "kind" | "details" | "masses">): KeyFigure | null {
  const rows = data.details;
  const massOf = (label: string) => data.masses?.[label] ?? null;
  const pairIndex = rows.findIndex((row) => splitWetDry(row.value) !== null);
  if (pairIndex >= 0) {
    const row = rows[pairIndex]!;
    const pair = splitWetDry(row.value)!;
    const dry = WET_ONLY_FIGURE_KINDS.has(data.kind) ? null : pair.dry;
    return { label: row.label, wet: pair.wet, dry, rowIndex: pairIndex, mass: massOf(row.label) };
  }
  if (data.kind === "feedstock") {
    const index = rows.findIndex((row) => row.label === FEEDSTOCK_FIGURE_LABEL);
    if (index >= 0) return { label: rows[index]!.label, wet: rows[index]!.value, dry: null, rowIndex: index, mass: massOf(rows[index]!.label) };
  }
  return null;
}

/** What a bin moved for this lineage: put in, applied, drawn, shipped, one row each. */
export function binFlowRows(data: Pick<ChainNodeData, "details">): LineageDetailRow[] {
  return data.details.filter((row) => BIN_FLOW_ROW_LABELS.has(row.label));
}

const sameKg = (left: number | null, right: number | null) =>
  left == null || right == null ? left === right : Math.abs(left - right) < SAME_MASS_KG;

/** What a link moved, wet and dry, with the sides its lane never records as unknown. */
function linkMass(link: RecordLink): { wetKg: number | null; dryKg: number | null } {
  return { wetKg: link.dryOnly ? null : link.wetKg, dryKg: link.wetOnly ? null : link.dryKg };
}

/**
 * Whether one side's links, together, moved exactly this mass on this basis:
 * every link carries the figure on the same basis (an applied share never
 * matches a recorded draw), and the wet and dry sums equal it.
 */
function linksMoved(links: RecordLink[], mass: RowMass): boolean {
  if (links.length === 0 || links.some((link) => link.equipment || link.basis !== mass.basis)) return false;
  const sum = (pick: (figure: { wetKg: number | null; dryKg: number | null }) => number | null) => {
    const values = links.map((link) => pick(linkMass(link)));
    return values.some((value) => value == null) ? null : values.reduce<number>((total, value) => total + value!, 0);
  };
  return sameKg(sum((figure) => figure.wetKg), mass.wetKg) && sameKg(sum((figure) => figure.dryKg), mass.dryKg);
}

/**
 * The rows left for Details once the key figure, a bin's stock and flow rows
 * and its code (under the title) have their own place. A fact is said once:
 * a row that repeats the title, or a mass that "Came from" or "Went to"
 * already moves on the same basis (compared as numbers, `RowMass`), is left
 * out. A bin named after what it holds says it once, in its title.
 */
export function detailRows(
  data: Pick<ChainNodeData, "kind" | "details" | "bin" | "shortCode" | "masses">,
  figure: KeyFigure | null,
  links?: RecordLinks,
): LineageDetailRow[] {
  const title = data.bin ? data.bin.name : data.shortCode;
  return data.details.filter((row, index) => {
    if (figure && index === figure.rowIndex) return false;
    const mass = data.masses?.[row.label];
    if (mass && links && (linksMoved(links.from, mass) || linksMoved(links.to, mass))) return false;
    if (!mass && row.value === title) return false;
    if (!data.bin) return true;
    if (row.label === BIN_STOCK_ROW_LABEL || BIN_FLOW_ROW_LABELS.has(row.label)) return false;
    return row.label !== "Code";
  });
}

/**
 * Neighbour rows whose figure only restates a summary above them: the one
 * link on its side moving exactly the record's key figure, or exactly a bin's
 * "In this lineage" row for that side. The row stays, as a link to the
 * record, without the repeated figure. A link with a recorded figure beside
 * its applied share is quiet only when both appear above: the applied share
 * in one summary and the recorded draw or shipment in another.
 */
export function restatedLinkIds(
  data: Pick<ChainNodeData, "masses">,
  figure: KeyFigure | null,
  links: RecordLinks,
): Set<string> {
  const quiet = new Set<string>();
  for (const side of ["from", "to"] as const) {
    const sideLinks = links[side];
    if (sideLinks.length !== 1) continue;
    const link = sideLinks[0]!;
    if (link.equipment) continue;
    const summaries = [
      ...(figure?.mass ? [figure.mass] : []),
      ...Object.values(data.masses ?? {}).filter((mass) => mass.side === side),
    ];
    const stated = (candidate: RecordLink) => summaries.some((mass) => linksMoved([candidate], mass));
    const recorded = link.recorded
      ? { ...link, basis: "recorded" as const, wetKg: link.recorded.wetKg, dryKg: link.recorded.dryKg, dryOnly: false, recorded: null }
      : null;
    if (stated(link) && (!recorded || stated(recorded))) quiet.add(link.nodeId);
  }
  return quiet;
}

/**
 * Where "View full record" goes: the record itself on its list, on the
 * lineage's facility (as the Map's record panel links it), never the bare
 * list. A bin carries its own link, on its own facility.
 */
export function recordSheetHref(nodeId: string, data: Pick<ChainNodeData, "kind" | "href" | "bin">, facilityId: string | null): string | null {
  if (!data.href) return null;
  if (data.bin) return data.href;
  return recordHref(recordKindOf(data.kind), nodeId.slice(nodeId.indexOf(":") + 1), { facilityId });
}
