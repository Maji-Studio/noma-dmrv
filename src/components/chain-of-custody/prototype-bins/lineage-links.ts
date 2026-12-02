/**
 * PROTOTYPE helpers shared by the variants: bin records by node id, a
 * record's neighbours with the mass moved on each link, the map graph with a
 * bin row on the records next to a bin, and the Sankey "In storage" rows
 * named after their product bin. Reads only what the payload already holds.
 */
import type { Edge, Node } from "@xyflow/react";
import type { ChainOfCustodyData, ChainStorageBinLineage } from "@/data-access/chain-of-custody";
import type { CreditBatchChainData } from "@/data-access/chain-of-custody-batch";
import type { CreditBatchSankeyData } from "@/lib/chain-of-custody/sankey";
import { formatMassKg } from "@/lib/format-utils";
import { isStorageBinNodeId, storageBinNodeId } from "@/lib/chain-of-custody/bin-routes";
import { LINEAGE_NODE_STYLES, STORAGE_BIN_KINDS, type LineageNodeKind } from "../chain-constants";
import type { ChainEdgeBuildData } from "../chain-edge-mass";
import type { ChainNodeData } from "../chain-node";
import { collapseStorageBins } from "../chain-graph-bins";

/** Every bin record the payload carries, keyed by its graph node id. */
export function binsByNodeId(
  batch: CreditBatchChainData | undefined,
  chain: ChainOfCustodyData | undefined,
): Map<string, ChainStorageBinLineage> {
  const lists = [
    ...(batch?.lineages.map((lineage) => lineage.chain.bins) ?? []),
    ...(batch?.rollForwards.map((rollForward) => rollForward.bins) ?? []),
    chain?.bins,
  ];
  const byId = new Map<string, ChainStorageBinLineage>();
  for (const bins of lists) for (const bin of bins ?? []) byId.set(storageBinNodeId(bin.id), bin);
  return byId;
}

export const isBinKind = (kind: LineageNodeKind) => STORAGE_BIN_KINDS.has(kind);

export interface RecordLink {
  nodeId: string;
  data: ChainNodeData;
  wetKg: number | null;
  dryKg: number | null;
  inferred: boolean;
  basis: ChainEdgeBuildData["massBasis"] | null;
  /** Reactor link: equipment, no mass. */
  equipment: boolean;
  wetOnly: boolean;
}

/** Feedstock-lane links are wet only: dry is never recorded there. */
const WET_ONLY_KINDS: ReadonlySet<LineageNodeKind> = new Set(["feedstock", "feedstockBin"]);

export function recordLinks(nodeId: string, nodes: Node[], edges: Edge[]): { from: RecordLink[]; to: RecordLink[] } {
  const byId = new Map(nodes.map((node) => [node.id, node.data as unknown as ChainNodeData]));
  const self = byId.get(nodeId);
  const link = (graphEdge: Edge, otherId: string): RecordLink[] => {
    const other = byId.get(otherId);
    if (!other || !self) return [];
    const data = graphEdge.data as ChainEdgeBuildData | undefined;
    return [{
      nodeId: otherId,
      data: other,
      wetKg: data?.wetKg ?? null,
      dryKg: data?.dryKg ?? null,
      inferred: data?.inferred === true,
      basis: data?.massBasis ?? null,
      equipment: data?.variant === "equipment",
      wetOnly: WET_ONLY_KINDS.has(other.kind) || WET_ONLY_KINDS.has(self.kind),
    }];
  };
  const byCode = (left: RecordLink, right: RecordLink) =>
    left.data.shortCode.localeCompare(right.data.shortCode, undefined, { numeric: true });
  return {
    from: edges.filter((graphEdge) => graphEdge.target === nodeId).flatMap((graphEdge) => link(graphEdge, graphEdge.source)).sort(byCode),
    to: edges.filter((graphEdge) => graphEdge.source === nodeId).flatMap((graphEdge) => link(graphEdge, graphEdge.target)).sort(byCode),
  };
}

/** "1,000 kg wet · 900 kg dry", wet first; a side with no figure is left out (it is derived). */
export function linkMassParts(link: Pick<RecordLink, "wetKg" | "dryKg" | "wetOnly">): { wet: string | null; dry: string | null } {
  const wet = link.wetKg == null ? null : `${formatMassKg(link.wetKg, { digits: 0 })} wet`;
  const dry = link.wetOnly || link.dryKg == null ? null : `${formatMassKg(link.dryKg, { digits: 0 })} dry`;
  return { wet, dry };
}

export function linkMassText(link: Pick<RecordLink, "wetKg" | "dryKg" | "wetOnly">): string | null {
  const { wet, dry } = linkMassParts(link);
  return [wet, dry].filter(Boolean).join(" · ") || null;
}

/** The word for what a link out of a bin measures: kept apart, never summed. */
export function binOutWord(binKind: LineageNodeKind, basis: RecordLink["basis"]): string {
  if (binKind === "feedstockBin") return "Drawn";
  if (basis === "applied") return "Applied";
  return binKind === "productBin" ? "Shipped" : "Drawn";
}

/**
 * The maps keep their record-to-record stages; each record next to a bin
 * gains one row naming it ("Feedstock bin: Cob pile"), so the walk says
 * where the material waited without a new stage.
 */
export function mapGraphWithBinRows(nodes: Node[], edges: Edge[]): { nodes: Node[]; edges: Edge[] } {
  const names = new Map<string, Map<string, string[]>>();
  const binOf = new Map(nodes.filter((node) => isStorageBinNodeId(node.id)).map((node) => [node.id, node.data as unknown as ChainNodeData]));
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
    if (isStorageBinNodeId(graphEdge.target) && !isStorageBinNodeId(graphEdge.source)) add(graphEdge.source, graphEdge.target);
    if (isStorageBinNodeId(graphEdge.source) && !isStorageBinNodeId(graphEdge.target)) add(graphEdge.target, graphEdge.source);
  }
  const withRows = nodes.map((node) => {
    const rows = names.get(node.id);
    if (!rows) return node;
    const data = node.data as unknown as ChainNodeData;
    const extra = [...rows].map(([label, list]) => ({ label, value: list.join(", ") }));
    return { ...node, data: { ...data, details: [...data.details, ...extra] } };
  });
  return collapseStorageBins(withRows, edges);
}

/** Product id → the product bin it sits in, from the payload's own links. */
function productBinNames(batch: CreditBatchChainData): Map<string, string> {
  const names = new Map<string, string>();
  const binName = (bins: ChainStorageBinLineage[] | undefined, id: string | null | undefined) =>
    id ? bins?.find((bin) => bin.id === id)?.name : undefined;
  for (const { chain } of batch.lineages) {
    const products = [chain.biocharProduct, ...(chain.products ?? []).map((entry) => entry.product)];
    for (const product of products) {
      const name = product ? binName(chain.bins, product.storageBinId) : undefined;
      if (product && name) names.set(product.id, name);
    }
  }
  for (const rollForward of batch.rollForwards) {
    for (const { product } of rollForward.products) {
      const name = binName(rollForward.bins, product.storageBinId);
      if (name) names.set(product.id, name);
    }
  }
  return names;
}

/** "In storage" rows: the product's bin after its blend ("Compost blend · Blend shed"). */
export function sankeyWithBinNames(sankey: CreditBatchSankeyData, batch: CreditBatchChainData): CreditBatchSankeyData {
  const names = productBinNames(batch);
  if (names.size === 0) return sankey;
  return {
    ...sankey,
    facts: {
      ...sankey.facts,
      products: sankey.facts.products.map((product) => {
        const bin = names.get(product.id);
        return bin ? { ...product, name: [product.name, bin].filter(Boolean).join(" · ") } : product;
      }),
    },
  };
}
