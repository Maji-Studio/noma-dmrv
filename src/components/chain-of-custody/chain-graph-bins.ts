/**
 * Storage bins as Flow chart records: bin nodes with their detail rows, the
 * edges into and out of them, the lineage walk through a bin, and the
 * bin-free projection the maps read. Routing and masses come from the pure
 * `bin-routes.ts` via the mass totals, so the graph and the totals agree.
 */
import type { ChainStorageBinLineage, ChainStorageBinType } from "@/data-access/chain-of-custody-bins";
import {
  isStorageBinNodeId,
  storageBinNodeId,
  type BinEdgeTotal,
  type BinFlow,
  type BinRoute,
} from "@/lib/chain-of-custody/bin-routes";
import { flowEdgeId, type LineageMassTotals } from "@/lib/chain-of-custody/lineage-mass-totals";
import { formatWetDryMass } from "@/lib/mass-moisture";
import type { Edge, Node } from "@xyflow/react";
import type { LineageNodeKind } from "./chain-constants";
import { formatKg, massLabel, type ChainEdgeBuildData, type EdgeMassBasis } from "./chain-edge-mass";
import type { LineageDetailRow, LineageGraphNode } from "./use-chain-graph";

export const BIN_KIND_BY_TYPE: Record<ChainStorageBinType, LineageNodeKind> = {
  feedstock_bin: "feedstockBin",
  biochar_bin: "biocharBin",
  product_bin: "productBin",
};

const FEEDSTOCK_DRAW_METHOD: Record<ChainStorageBinLineage["stockMode"], string> = {
  split: "In order",
  mix: "Mass weighted",
};
const OUTPUT_STOCK_MODE: Record<ChainStorageBinLineage["stockMode"], string> = {
  split: "Split bin",
  mix: "Mix bin",
};
const ARCHIVED_STATUS = "Archived";

/** The in and out rows per bin type and basis: what each figure measures. */
const FLOW_LABELS: Record<ChainStorageBinType, { in: string | null; out: Record<EdgeMassBasis, string> }> = {
  // An intake's share is derived from the draw method and always equals the
  // runs' recorded draws, so a feedstock bin shows the recorded side only.
  feedstock_bin: { in: null, out: { applied: "Drawn by these runs", recorded: "Drawn by these runs" } },
  biochar_bin: { in: "Run output put in", out: { applied: "Applied from this bin", recorded: "Drawn into products" } },
  product_bin: { in: "Products put in", out: { applied: "Applied from this bin", recorded: "Shipped from this bin" } },
};

function flowValue(side: BinFlow["in"], wetOnly: boolean): string | null {
  if (!side.known) return null;
  return wetOnly ? formatKg(side.wet) : formatWetDryMass({ wetKg: side.wet, dryKg: side.dry });
}

function binDetails(bin: ChainStorageBinLineage, flow: BinFlow | undefined, basis: EdgeMassBasis): LineageDetailRow[] {
  const rows: LineageDetailRow[] = [];
  const push = (label: string, value: string | null) => {
    if (value) rows.push({ label, value });
  };
  const feedstock = bin.binType === "feedstock_bin";
  push("Code", bin.code);
  push("Holds", bin.holds);
  push(feedstock ? "Draw method" : "Stock mode", (feedstock ? FEEDSTOCK_DRAW_METHOD : OUTPUT_STOCK_MODE)[bin.stockMode]);
  push(
    "Stock now",
    feedstock
      ? formatKg(bin.currentWetMassKg)
      : formatWetDryMass({ wetKg: bin.currentWetMassKg, dryKg: bin.currentDryMassKg }),
  );
  const labels = FLOW_LABELS[bin.binType];
  if (flow && labels.in) push(labels.in, flowValue(flow.in, feedstock));
  if (flow) push(labels.out[basis], flowValue(flow.out, feedstock));
  return rows;
}

/**
 * Bin records for a lineage, each with what this lineage set moved in and out
 * of it on the totals' basis (applied for rollbacks, recorded for
 * roll-forwards). Only bins an edge reaches are drawn.
 */
export function buildBinNodes(
  bins: readonly ChainStorageBinLineage[] | undefined,
  routes: readonly BinRoute[],
  totals: LineageMassTotals,
  basis: EdgeMassBasis,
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
      details: binDetails(bin, totals.binFlows?.get(id), basis),
    }];
  });
}

function binEdge(total: BinEdgeTotal): Edge {
  const hasFigure = total.wetKg != null || total.dryKg != null;
  // Feedstock-lane edges are wet only: dry is never recorded there.
  const kgLabel = total.wetOnly
    ? massLabel({ value: total.wetKg, unit: "kg" })
    : hasFigure ? formatWetDryMass({ wetKg: total.wetKg, dryKg: total.dryKg }) : null;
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
      flowKeys: total.flowKeys,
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
    edges.set(id, binEdge(total));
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
