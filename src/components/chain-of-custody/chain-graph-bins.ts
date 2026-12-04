/**
 * Storage bins as Flow chart records: bin nodes with their detail rows, the
 * edges into and out of them, the lineage walk through a bin, and the
 * bin-free projection the maps read. Routing and masses come from the pure
 * `bin-routes.ts` via the mass totals, so the graph and the totals agree.
 */
import type { ChainStorageBinLineage, ChainStorageBinType } from "@/data-access/chain-of-custody-bins";
import {
  binFlows,
  isStorageBinNodeId,
  storageBinNodeId,
  type BinEdgeTotal,
  type BinFlow,
  type BinFlowEdge,
  type BinFlowSide,
  type BinRoute,
} from "@/lib/chain-of-custody/bin-routes";
import { flowEdgeId, type LineageMassTotals } from "@/lib/chain-of-custody/lineage-mass-totals";

import { formatWetDryMass } from "@/lib/mass-moisture";
// The Storage bins sheet's own words for the same setting.
import { FEEDSTOCK_STOCK_MODE_LABELS, OUTPUT_STOCK_MODE_LABELS } from "@/schemas/storage-locations";
import type { Edge, Node } from "@xyflow/react";
import { CODE_ROW_LABEL, LINEAGE_NODE_STYLES, type LineageNodeKind } from "./chain-constants";
import { dryLabel, formatKg, formatMovedMass, wetDryKgLabel, wetLabel, type ChainEdgeBuildData, type EdgeMassBasis } from "./chain-edge-mass";
import type { ChainNodeData } from "./chain-node";
import type { LineageDetailRow, LineageGraphNode, RowMass } from "./use-chain-graph";

export const BIN_KIND_BY_TYPE: Record<ChainStorageBinType, LineageNodeKind> = {
  feedstock_bin: "feedstockBin",
  biochar_bin: "biocharBin",
  product_bin: "productBin",
};

/** The shared StatusBadge key, so an archived bin looks as it does on Storage bins. */
const ARCHIVED_STATUS = "archived";

/**
 * The in and out rows per bin type and basis: what each figure measures. A
 * batch's roll-forwards only add the hops its applications lack, so beside an
 * applied row the recorded row names what is not applied yet.
 */
const FLOW_LABELS: Record<ChainStorageBinType, {
  in: string | null;
  out: Record<EdgeMassBasis, string>;
  notApplied: string;
}> = {
  // An intake's share is derived from the draw method and always equals the
  // runs' recorded draws, so a feedstock bin shows the recorded side only.
  feedstock_bin: {
    in: null,
    out: { applied: "Drawn by these runs", recorded: "Drawn by these runs" },
    notApplied: "Drawn by these runs",
  },
  biochar_bin: {
    in: "Run output put in",
    out: { applied: "Applied from this bin", recorded: "Drawn into products" },
    notApplied: "Drawn, not applied yet",
  },
  product_bin: {
    in: "Products put in",
    out: { applied: "Applied from this bin", recorded: "Shipped from this bin" },
    notApplied: "Shipped, not applied yet",
  },
};

/** Every flow row label a bin's details can carry: the record sheet lists them apart. */
export const BIN_FLOW_ROW_LABELS: ReadonlySet<string> = new Set(
  Object.values(FLOW_LABELS).flatMap((labels) => [labels.in, ...Object.values(labels.out), labels.notApplied]).filter(
    (label): label is string => label != null,
  ),
);
/** The bin's own stock row: the record sheet shows it as its key figure. */
export const BIN_STOCK_ROW_LABEL = "Stock now";

/**
 * A flow row's figure. A sum is derived, so a side one member lacks is left
 * out and the known side stands alone, named (the member records show their
 * own gaps); a row with neither side known is left out.
 */
function flowValue(side: BinFlowSide, wetOnly: boolean): string | null {
  if (!side.known) return null;
  // The feedstock lane is wet only; the row names its basis as the rest of the sheet does.
  if (wetOnly) return wetLabel(side.wet);
  // Applied shares out of a biochar bin carry dry biochar only.
  if (side.wet == null) return dryLabel(side.dry);
  if (side.dry == null) return wetLabel(side.wet);
  return formatMovedMass({ wetKg: side.wet, dryKg: side.dry });
}

/** Which side of the bin a flow row sums: what came in, or what went out. */
export type BinFlowRowSide = "from" | "to";

function flowRows(bin: ChainStorageBinLineage, flow: BinFlow): { rows: LineageDetailRow[]; masses: Record<string, RowMass> } {
  const rows: LineageDetailRow[] = [];
  const masses: Record<string, RowMass> = {};
  const push = (label: string | null, side: BinFlowSide | undefined, basis: EdgeMassBasis, direction: BinFlowRowSide) => {
    const value = label && side ? flowValue(side, bin.binType === "feedstock_bin") : null;
    if (!label || !value || !side) return;
    rows.push({ label, value });
    masses[label] = { wetKg: side.wet, dryKg: bin.binType === "feedstock_bin" ? null : side.dry, basis, side: direction };
  };
  const labels = FLOW_LABELS[bin.binType];
  push(labels.in, flow.in, "recorded", "from");
  push(labels.out.applied, flow.out.applied, "applied", "to");
  push(labels.out.recorded, flow.out.recorded, "recorded", "to");
  push(labels.notApplied, flow.out.notApplied, "recorded", "to");
  return { rows, masses };
}

function binDetails(bin: ChainStorageBinLineage): LineageDetailRow[] {
  const rows: LineageDetailRow[] = [];
  const push = (label: string, value: string | null) => {
    if (value) rows.push({ label, value });
  };
  const feedstock = bin.binType === "feedstock_bin";
  push(CODE_ROW_LABEL, bin.code);
  // A biochar bin's contents are its kind (and its Uncarbonized tag), said in
  // the sheet's header; feedstock and product bins name what they hold.
  if (bin.binType !== "biochar_bin") push("Holds", bin.holds);
  push(feedstock ? "Draw method" : "Stock mode", (feedstock ? FEEDSTOCK_STOCK_MODE_LABELS : OUTPUT_STOCK_MODE_LABELS)[bin.stockMode]);
  push(
    BIN_STOCK_ROW_LABEL,
    feedstock
      ? formatKg(bin.currentWetMassKg)
      : formatWetDryMass({ wetKg: bin.currentWetMassKg, dryKg: bin.currentDryMassKg }),
  );
  return rows;
}

/**
 * Bin records for a lineage: only bins a route reaches are drawn. What moved
 * through them is added once the graph's edges are merged
 * (`withBinFlowDetails`).
 */
export function buildBinNodes(
  bins: readonly ChainStorageBinLineage[] | undefined,
  routes: readonly BinRoute[],
): LineageGraphNode[] {
  const reached = new Set(routes.flatMap((route) => [route.from, route.to]));
  return (bins ?? []).flatMap((bin) => {
    const id = storageBinNodeId(bin.id);
    if (!reached.has(id)) return [];
    return [{
      id,
      kind: BIN_KIND_BY_TYPE[bin.binType],
      // Lists show bin names over codes; the code is in the details.
      code: bin.name,
      shortCode: bin.name,
      href: bin.href,
      status: bin.archived ? ARCHIVED_STATUS : null,
      date: null,
      details: binDetails(bin),
      bin,
    }];
  });
}

/**
 * Each bin's flow rows over the final, deduped edge set: what the drawn
 * records put in and took out, so every edge on the chart is counted once and
 * a batch's roll-forward runs count as well as its applied ones.
 */
export function withBinFlowDetails(nodes: LineageGraphNode[], edges: readonly Edge[]): LineageGraphNode[] {
  const flowEdges: BinFlowEdge[] = edges.flatMap((graphEdge) => {
    if (!isStorageBinNodeId(graphEdge.source) && !isStorageBinNodeId(graphEdge.target)) return [];
    const data = graphEdge.data as ChainEdgeBuildData | undefined;
    if (!data) return [];
    return [{
      from: graphEdge.source, to: graphEdge.target, wetKg: data.wetKg, dryKg: data.dryKg, basis: data.massBasis,
      recorded: data.recordedWetKg !== undefined ? { wetKg: data.recordedWetKg ?? null, dryKg: data.recordedDryKg ?? null } : null,
    }];
  });
  const flows = binFlows(flowEdges);
  return nodes.map((node) => {
    const flow = node.bin ? flows.get(node.id) : undefined;
    if (!node.bin || !flow) return node;
    const { rows, masses } = flowRows(node.bin, flow);
    return { ...node, details: [...node.details, ...rows], masses: { ...node.masses, ...masses } };
  });
}

/** A bin edge from its total: the shown figures, and an applied edge's recorded ones beside them. */
export function binEdgeOf(total: BinEdgeTotal): Edge {
  // Feedstock-lane edges are wet only: dry is never recorded there.
  const kgLabel = wetDryKgLabel(total.wetKg, total.dryKg, total);
  return {
    id: flowEdgeId(total.from, total.to),
    source: total.from,
    target: total.to,
    type: "chainEdge",
    data: {
      variant: "flow",
      inferred: total.inferred,
      mass: total.mass,
      unit: total.mass == null ? null : total.unit,
      massFooting: total.mass == null ? null : total.footing,
      wetKg: total.wetKg,
      dryKg: total.dryKg,
      kgLabel,
      pctLabel: null,
      massBasis: total.basis,
      wetOnly: total.wetOnly,
      dryOnly: total.dryOnly,
      flowKeys: total.flowKeys,
      ...(total.recorded ? { recordedWetKg: total.recorded.wetKg, recordedDryKg: total.recorded.dryKg } : {}),
    } satisfies ChainEdgeBuildData,
  };
}

/** The edges a lineage's routes draw, each once, with the totals' mass and flow keys. */
export function buildBinEdges(routes: readonly BinRoute[], totals: LineageMassTotals): Edge[] {
  const edges = new Map<string, Edge>();
  for (const route of routes) {
    const id = flowEdgeId(route.from, route.to);
    const total = totals.binEdges?.get(id);
    if (!total || edges.has(id)) continue;
    edges.set(id, binEdgeOf(total));
  }
  return [...edges.values()];
}

export function flowKeysOf(graphEdge: Edge): readonly string[] | null {
  const keys = (graphEdge.data as { flowKeys?: readonly string[] } | undefined)?.flowKeys;
  return keys && keys.length > 0 ? keys : null;
}

/**
 * A roll-forward edge whose id a rollback edge already holds keeps the
 * rollback's mass, but its flow keys join, so the walk through the bin still
 * reaches the roll-forward's records.
 */
export function mergeFlowKeys(existing: Edge, incoming: Edge): Edge {
  const ours = flowKeysOf(existing);
  const theirs = flowKeysOf(incoming);
  if (!ours || !theirs) return existing;
  const union = [...new Set([...ours, ...theirs])].sort();
  if (union.length === ours.length) return existing;
  return { ...existing, data: { ...existing.data, flowKeys: union } };
}

/**
 * The record hop a flow key names (`from>to`); terminal and draw-only keys
 * name no hop.
 */
function hopOf(key: string): { from: string; to: string } | null {
  const [from, to] = key.split(">");
  return from && to ? { from, to } : null;
}

/**
 * The graph without its bins, every hop a bin carried drawn record to record
 * again: what the maps read, so their stages and chains stay as they were.
 */
export function collapseStorageBins(nodes: Node[], edges: Edge[]): { nodes: Node[]; edges: Edge[] } {
  const kept = nodes.filter((node) => !isStorageBinNodeId(node.id));
  const ids = new Set(kept.map((node) => node.id));
  const byId = new Map<string, Edge>();
  for (const graphEdge of edges) {
    if (!isStorageBinNodeId(graphEdge.source) && !isStorageBinNodeId(graphEdge.target)) {
      byId.set(graphEdge.id, graphEdge);
    }
  }
  for (const graphEdge of edges) {
    if (!isStorageBinNodeId(graphEdge.source)) continue;
    for (const key of flowKeysOf(graphEdge) ?? []) {
      const hop = hopOf(key);
      if (!hop || hop.to !== graphEdge.target || !ids.has(hop.from)) continue;
      const id = flowEdgeId(hop.from, hop.to);
      if (!byId.has(id)) byId.set(id, { ...graphEdge, id, source: hop.from, target: hop.to });
    }
  }
  return { nodes: kept, edges: [...byId.values()] };
}

/**
 * The graph the maps read: records only, as `collapseStorageBins` draws it,
 * and each record next to a bin gains one row naming it ("Feedstock bin:
 * Forestry waste"), so a map walk says where the material waited without a
 * bin stage or step.
 */
export function mapGraphOf(nodes: Node[], edges: Edge[]): { nodes: Node[]; edges: Edge[] } {
  const binOf = new Map(
    nodes.filter((node) => isStorageBinNodeId(node.id)).map((node) => [node.id, node.data as unknown as ChainNodeData]),
  );
  const names = new Map<string, Map<string, string[]>>();
  const add = (recordId: string, binId: string) => {
    const bin = binOf.get(binId);
    if (!bin) return;
    const label = LINEAGE_NODE_STYLES[bin.kind].label;
    const rows = names.get(recordId) ?? new Map<string, string[]>();
    const list = rows.get(label) ?? [];
    if (!list.includes(bin.shortCode)) list.push(bin.shortCode);
    rows.set(label, list);
    names.set(recordId, rows);
  };
  for (const graphEdge of edges) {
    const fromBin = isStorageBinNodeId(graphEdge.source);
    const toBin = isStorageBinNodeId(graphEdge.target);
    if (toBin && !fromBin) add(graphEdge.source, graphEdge.target);
    if (fromBin && !toBin) add(graphEdge.target, graphEdge.source);
  }
  const withRows = nodes.map((node) => {
    const rows = names.get(node.id);
    if (!rows) return node;
    const data = node.data as unknown as ChainNodeData;
    const binRows = [...rows].map(([label, list]) => ({ label, value: list.join(", ") }));
    return { ...node, data: { ...data, details: [...data.details, ...binRows] } };
  });
  return collapseStorageBins(withRows, edges);
}
