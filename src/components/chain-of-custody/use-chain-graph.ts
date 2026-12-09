import type {
  ChainBiocharProductLineage,
  ChainDeliveryLineage,
  ChainOrderLineage,
  ChainOfCustodyData,
  ChainSourceLineage,
  ChainStorageBinLineage,
} from "@/data-access/chain-of-custody";
import type { ChainRunRollForward } from "@/data-access/chain-of-custody-roll-forward";
import {
  applicationNodeId,
  buildRollbackMassTotals,
  buildRollForwardMassTotals,
  deliveryNodeId,
  edgeMass,
  flowEdgeId,
  nodeMass,
  productNodeId,
  productionRunNodeId,
  sourceAllocationMass,
  type LineageMassTotals,
} from "@/lib/chain-of-custody/lineage-mass-totals";
import {
  intakeDrawBin,
  isStorageBinNodeId,
  storageBinNodeId,
  lineageBinPredicate,
  rollbackBinRoutes,
  rollForwardBinRoutes,
  throughBin,
  totalBinRoutes,
} from "@/lib/chain-of-custody/bin-routes";
import { intakeWetDrawnKg, resolveChainSources } from "@/lib/chain-of-custody/sources";
import { isMissingValueCopy, MISSING_VALUE } from "@/lib/copy-utils";
import { formatCalendarDate, formatDate, formatFacilityDay } from "@/lib/format-utils";
import type { Edge, Node } from "@xyflow/react";
import { CODE_ROW_LABEL, INTAKE_DRAWN_LABEL, LINEAGE_NODE_STYLES, type LineageNodeKind } from "./chain-constants";
import {
  computeEdgeShareLabels,
  dryLabel,
  formatKg,
  formatMovedMass,
  laneKg,
  wetLabel,
  massLabel,
  type ChainEdgeBuildData,
  type EdgeMass,
  type EdgeMassBasis,
  type EdgeMassFooting,
} from "./chain-edge-mass";
import { binEdgeOf, buildBinEdges, buildBinNodes, flowKeysOf, mergeFlowKeys, withBinFlowDetails } from "./chain-graph-bins";
import type { ChainNodeData } from "./chain-node";
import { expandProductLineages } from "./expand-product-lineages";

export type { ChainEdgeBuildData, EdgeMassBasis } from "./chain-edge-mass";

/** One label/value row in a record's detail sheet and map popup. */
export interface LineageDetailRow {
  label: string;
  value: string;
}

/**
 * The figures behind a mass row, by its label, so the record sheet compares
 * numbers and their basis (never formatted text) when it says a fact once.
 */
export interface RowMass {
  wetKg: number | null;
  dryKg: number | null;
  basis: EdgeMassBasis;
  /** A bin's flow row: which of its links it totals (came in, went out). */
  side?: "from" | "to";
}

/**
 * The node's lineage: every node upstream of it (walking edges backwards to
 * its sources) and every node downstream (walking them forwards), plus the
 * node itself. Siblings that only share a parent are left out, so focusing
 * one run in a batch lights that run's intakes, products, deliveries and
 * applications, not every other run that fed the same product. Used by the
 * Flow chart's hover and selection and by the cross-surface focus (bar ⇄ map
 * ⇄ Flow). Returns null when no node is given (nothing focused → everything
 * full strength).
 *
 * A storage bin is shared by every record that filled or drew it, so the walk
 * passes through a bin only along the record hops it entered with (the edges'
 * `flowKeys`): one run's lineage lights its own intakes in a shared feedstock
 * bin, not every intake in it. Focusing the bin itself lights all of them.
 */
export function reachableNodeIds(
  nodeId: string | null,
  edges: Edge[]
): Set<string> | null {
  if (!nodeId) return null;
  const downstream = new Map<string, Edge[]>();
  const upstream = new Map<string, Edge[]>();
  for (const graphEdge of edges) {
    downstream.set(graphEdge.source, [...(downstream.get(graphEdge.source) ?? []), graphEdge]);
    upstream.set(graphEdge.target, [...(upstream.get(graphEdge.target) ?? []), graphEdge]);
  }

  const reachable = new Set<string>([nodeId]);
  const walks: Array<[Map<string, Edge[]>, (graphEdge: Edge) => string]> = [
    [upstream, (graphEdge) => graphEdge.source],
    [downstream, (graphEdge) => graphEdge.target],
  ];
  for (const [adjacency, nextOf] of walks) {
    // Per node: "all" once walked without a restriction, else the flow keys walked so far.
    const explored = new Map<string, "all" | Set<string>>([[nodeId, "all"]]);
    const queue: Array<{ id: string; keys: ReadonlySet<string> | null }> = [{ id: nodeId, keys: null }];
    while (queue.length > 0) {
      const { id, keys } = queue.pop()!;
      for (const graphEdge of adjacency.get(id) ?? []) {
        const edgeKeys = flowKeysOf(graphEdge);
        if (keys && edgeKeys && !edgeKeys.some((key) => keys.has(key))) continue;
        const next = nextOf(graphEdge);
        // Entering a bin carries this edge's hops; any other record forgets them.
        const nextKeys = isStorageBinNodeId(next) && edgeKeys ? new Set(edgeKeys) : null;
        const before = explored.get(next);
        if (before === "all") continue;
        if (nextKeys && before && [...nextKeys].every((key) => before.has(key))) continue;
        explored.set(next, nextKeys ? new Set([...(before ?? []), ...nextKeys]) : "all");
        reachable.add(next);
        queue.push({ id: next, keys: nextKeys });
      }
    }
  }
  return reachable;
}

export interface LineageGraphNode {
  id: string;
  kind: LineageNodeKind;
  /** Sheet heading. */
  code: string;
  /** The record's own code, shown under its Flow chart node. */
  shortCode: string;
  href: string | null;
  status?: string | null;
  /** Formatted event date, shown in the detail sheet. */
  date: string | null;
  /** Label/value rows below the primary line (masses, parties, identifiers). */
  details: LineageDetailRow[];
  /** A storage bin's record, for the flow rows added once edges are merged. */
  bin?: ChainStorageBinLineage;
  /** The figures behind the mass rows, by row label (`RowMass`). */
  masses?: Record<string, RowMass>;
}

// Stroke and the mass label chip live in ChainEdge (chain-edge.tsx).
/** A run's biochar in this lineage's products, in operator words. */
const APPLIED_FROM_RUN_LABEL = "Applied from this run";
/** A product's biochar applied in this lineage ("batch" would read as the credit batch). */
const APPLIED_FROM_PRODUCT_LABEL = "Applied from this product";

/**
 * The wet feedstock a run took in: its recorded draws from feedstock bins
 * when it has any, else its intakes' wet allocations when every one is known.
 */
function runFeedstockWetKg(source: ChainSourceLineage): number | null {
  const draws = source.feedstockDraws ?? [];
  if (draws.length > 0) return draws.reduce((sum, draw) => sum + draw.wetMassKg, 0);
  const used = source.feedstocks.map((feedstock) => feedstock.wetMassUsedKg);
  if (used.length === 0 || used.some((value) => value == null)) return null;
  return used.reduce<number>((sum, value) => sum + (value ?? 0), 0);
}

function formatDateOrNull(value: Date | string | null | undefined, calendarDay = false): string | null {
  if (!value) return null;
  const formatted = calendarDay ? formatCalendarDate(value) : formatDate(value);
  return isMissingValueCopy(formatted) ? null : formatted;
}

/** A wet and dry row whose figures the record sheet can compare (`RowMass`). */
function addMassRow(
  rows: LineageDetailRow[],
  masses: Record<string, RowMass>,
  label: string,
  mass: { wetKg: number | null; dryKg: number | null },
  basis: EdgeMassBasis,
  value: string = formatMovedMass(mass),
) {
  if (!value) return;
  rows.push({ label, value });
  masses[label] = { wetKg: mass.wetKg, dryKg: mass.dryKg, basis };
}

function addRow(
  rows: LineageDetailRow[],
  label: string,
  value: string | null | undefined
) {
  if (value) {
    rows.push({ label, value });
  }
}

/**
 * A run's "Feedstock in": wet drawn and dry, both worked out from its draws
 * and intakes. A side that cannot be worked out is left out and the known
 * side stands alone, named; with neither the row is left out. Never "Not
 * recorded": nobody records these sums.
 */
function feedstockInValue(wetKg: number | null, dryKg: number | null): string | null {
  if (wetKg == null) return dryLabel(dryKg);
  if (dryKg == null) return wetLabel(wetKg);
  return formatMovedMass({ wetKg, dryKg });
}

const INTAKE_DRY_LABEL = "Intake dry mass";

/** Reactor, feedstock and production-run records for a set of chain sources. */
function buildSourceNodes(
  sources: ChainSourceLineage[],
  totals?: LineageMassTotals,
): LineageGraphNode[] {
  const nodes: LineageGraphNode[] = [];
  const seenNodeIds = new Set<string>();

  for (const source of sources) {
    const reactor = source.reactor;
    if (!reactor || seenNodeIds.has(`reactor:${reactor.id}`)) continue;
    const details: LineageDetailRow[] = [];
    addRow(details, CODE_ROW_LABEL, reactor.code);
    addRow(details, "Type", reactor.reactorType ?? MISSING_VALUE.notSet);

    nodes.push({
      id: `reactor:${reactor.id}`,
      kind: "reactor",
      // The reactor's name, as every list and sheet calls it; its code is in the details.
      code: reactor.identifier,
      shortCode: reactor.identifier,
      href: reactor.href,
      date: null,
      details,
    });
    seenNodeIds.add(`reactor:${reactor.id}`);
  }

  const drawnByIntake = intakeWetDrawnKg(sources);
  const sortedFeedstocks = sources
    .flatMap((source) => source.feedstocks)
    .sort((left, right) =>
    left.code.localeCompare(right.code)
  );
  for (const feedstock of sortedFeedstocks) {
    if (seenNodeIds.has(`feedstock:${feedstock.id}`)) continue;
    const details: LineageDetailRow[] = [];
    const masses: Record<string, RowMass> = {};
    addRow(details, "Type", feedstock.feedstockTypeName);
    addRow(details, "Supplier", feedstock.supplierName);
    const drawn = drawnByIntake.get(feedstock.id) ?? null;
    // The precision that keeps a small draw visible, as the intake's link rows show it.
    const drawnText = laneKg(drawn);
    if (drawnText) addMassRow(details, masses, INTAKE_DRAWN_LABEL, { wetKg: drawn, dryKg: null }, "recorded", drawnText);
    addRow(details, INTAKE_DRY_LABEL, formatKg(feedstock.massDryKg));

    nodes.push({
      id: `feedstock:${feedstock.id}`,
      kind: "feedstock",
      code: feedstock.code,
      shortCode: feedstock.code,
      href: feedstock.href,
      status: feedstock.status,
      date: formatDateOrNull(feedstock.deliveryDate, true),
      details,
      masses,
    });
    seenNodeIds.add(`feedstock:${feedstock.id}`);
  }

  for (const source of sources) {
    const productionRun = source.productionRun;
    const allocated = (totals ? nodeMass(totals, productionRunNodeId(productionRun.id)) : null) ?? {
      wetKg: source.allocatedWetMassKg,
      dryKg: source.allocatedDryMassKg,
    };
    const details: LineageDetailRow[] = [];
    const masses: Record<string, RowMass> = {};
    // Biochar out leads (the run's key figure); the feedstock row states its
    // basis, wet drawn first, so it never reads as a second, smaller figure.
    addMassRow(details, masses, "Biochar out", {
      wetKg: productionRun.biocharOutputKg ?? null,
      dryKg: productionRun.biocharDryMassKg,
    }, "recorded");
    addRow(details, "Feedstock in", feedstockInValue(runFeedstockWetKg(source), productionRun.feedstockMassDryKg));
    if (
      allocated.wetKg != null ||
      allocated.dryKg != null
    ) {
      addMassRow(details, masses, APPLIED_FROM_RUN_LABEL, allocated, "applied");
    }

    nodes.push({
      id: productionRunNodeId(productionRun.id),
      kind: "productionRun",
      code: productionRun.biocharStorageName ?? productionRun.code,
      shortCode: productionRun.code,
      href: productionRun.href,
      status: productionRun.status,
      date: formatDateOrNull(productionRun.date),
      details,
      masses,
    });
  }

  return nodes;
}

function productCardCode(product: ChainBiocharProductLineage): string {
  return `${product.code} · ${product.formulationName ?? "Pure biochar"}`;
}

function buildDeliveryNode(delivery: Omit<ChainDeliveryLineage, "proofOfDeliveryCount">, timeZone: string): LineageGraphNode {
  const details: LineageDetailRow[] = [];
  const masses: Record<string, RowMass> = {};
  addMassRow(details, masses, "Biochar delivered", {
    wetKg: delivery.deliveredWetMassKg ?? null,
    dryKg: delivery.massDryKg ?? null,
  }, "recorded");
  return {
    id: deliveryNodeId(delivery.id),
    kind: "delivery",
    code: "Delivery",
    shortCode: delivery.code,
    href: delivery.href,
    status: delivery.status,
    date: formatFacilityDay(delivery.deliveryDate, timeZone),
    details,
    masses,
  };
}

function buildOrderNode(order: ChainOrderLineage): LineageGraphNode {
  const details: LineageDetailRow[] = [];
  addRow(details, "Quantity", formatMovedMass({ wetKg: order.quantityKg, dryKg: null }));
  return { id: `order:${order.id}`, kind: "order", code: "Order", shortCode: order.code,
    href: order.href, date: formatDateOrNull(order.orderDate, true), details };
}

/** Also feeds the Carbon Viewer's marker popups (same codes + detail rows). */
export function buildLineageNodes(
  data: ChainOfCustodyData,
  timeZone: string,
  totals: LineageMassTotals = buildRollbackMassTotals(expandProductLineages(data)),
  productMassBasis: "sourceAllocation" | "applied" = "sourceAllocation",
): LineageGraphNode[] {
  if (data.products?.length) {
    const nodes = expandProductLineages(data).flatMap(slice => buildLineageNodes(slice, timeZone, totals, productMassBasis));
    return [...new Map(nodes.map(node => [node.id, node])).values()];
  }
  const sources = resolveChainSources(data);
  const nodes = buildSourceNodes(sources, totals);

  if (data.biocharProduct) {
    const productId = productNodeId(data.biocharProduct.id);
    const details: LineageDetailRow[] = [];
    const masses: Record<string, RowMass> = {};
    addMassRow(details, masses, APPLIED_FROM_PRODUCT_LABEL,
      productMassBasis === "applied" ? nodeMass(totals, productId) : sourceAllocationMass(totals, productId), "applied");

    nodes.push({
      id: productNodeId(data.biocharProduct.id),
      kind: "biocharProduct",
      code: productCardCode(data.biocharProduct),
      shortCode: data.biocharProduct.code,
      href: data.biocharProduct.href,
      status: data.biocharProduct.status,
      date: formatDateOrNull(data.biocharProduct.productionDate),
      details,
      masses,
    });
  }

  for (const order of data.delivery.lines?.map(line => line.order) ?? (data.order ? [data.order] : [])) {
    nodes.push(buildOrderNode(order));
  }

  nodes.push(buildDeliveryNode(data.delivery, timeZone));

  {
    const details: LineageDetailRow[] = [];
    const masses: Record<string, RowMass> = {};
    addRow(details, "Field", data.application.fieldIdentifier);
    addMassRow(details, masses, "Biochar applied", nodeMass(totals, applicationNodeId(data.application.id)), "applied");

    nodes.push({
      id: applicationNodeId(data.application.id),
      kind: "application",
      code:
        data.application.fieldIdentifier ?? "Field application",
      shortCode: data.application.fieldIdentifier ?? data.application.code,
      href: data.application.href,
      status: data.application.status,
      date: formatDateOrNull(data.application.applicationDate, true),
      details,
      masses,
    });
  }

  nodes.push(...buildBinNodes(data.bins, rollbackBinRoutes(data)));
  return nodes;
}

function edge(
  source: string,
  target: string,
  opts?: {
    mass?: EdgeMass | null;
    massLabel?: string | null;
    wetKg?: number | null;
    dryKg?: number | null;
    variant?: "flow" | "equipment";
    inferred?: boolean;
    massBasis?: EdgeMassBasis;
    massFooting?: EdgeMassFooting | null;
    wetOnly?: boolean;
  },
): Edge {
  const mass = opts?.mass ?? null;
  return {
    id: flowEdgeId(source, target),
    source,
    target,
    type: "chainEdge",
    data: {
      variant: opts?.variant ?? "flow",
      inferred: opts?.inferred ?? false,
      mass: mass?.value ?? null,
      unit: mass?.unit ?? null,
      massFooting: mass?.value == null ? null : (opts?.massFooting ?? null),
      wetKg: opts?.wetKg ?? null,
      dryKg: opts?.dryKg ?? null,
      kgLabel: opts?.massLabel ?? massLabel(mass),
      pctLabel: null,
      massBasis: opts?.massBasis ?? "applied",
      ...(opts?.wetOnly ? { wetOnly: true } : {}),
    } satisfies ChainEdgeBuildData,
  };
}

/**
 * Feedstock → run flows and the reactor's equipment link for one source. A run
 * records what it drew from a feedstock bin; which intakes that wood came from
 * follows from the bin's draw order, so the intake links are inferred.
 */
function buildSourceEdges(
  source: ChainSourceLineage,
  hasBin: ReturnType<typeof lineageBinPredicate>,
): Edge[] {
  const edges: Edge[] = [];
  const productionRun = source.productionRun;
  for (const feedstock of source.feedstocks) {
    // Through a feedstock bin the run recorded a draw from, the bin edges draw the intake's link.
    if (intakeDrawBin(source, feedstock, hasBin)) continue;
    edges.push(
      edge(`feedstock:${feedstock.id}`, productionRunNodeId(productionRun.id), {
        mass: { value: feedstock.wetMassUsedKg, unit: "kg" },
        // The feedstock lane is wet only: dry is never recorded there.
        wetKg: feedstock.wetMassUsedKg,
        wetOnly: true,
        massFooting: "wet",
        inferred: true,
        // The intake's share of the run's recorded draws: the basis of its
        // "Wet drawn into runs" figure, as its link through a bin carries.
        massBasis: "recorded",
      })
    );
  }

  if (source.reactor) {
    // Equipment association, not a mass flow — drawn as a quiet dashed link.
    edges.push(
      edge(`reactor:${source.reactor.id}`, productionRunNodeId(productionRun.id), {
        variant: "equipment",
      })
    );
  }
  return edges;
}

/**
 * Every flow edge is labeled with the mass moving along it, so the hand-offs
 * between records read directly off the graph. (Per-step CO₂e isn't recorded
 * along the lineage — the batch-level net removal lives on the Sankey.)
 */
function buildLineageEdges(data: ChainOfCustodyData, totals: LineageMassTotals): Edge[] {
  const edges: Edge[] = [];
  const sources = resolveChainSources(data);
  const hasBin = lineageBinPredicate(data);

  for (const source of sources) {
    edges.push(...buildSourceEdges(source, hasBin));
    // Through the run's own output bin the bin edges draw the hop; otherwise the direct edge stays.
    if (data.biocharProduct && !throughBin(source.productionRun.biocharStorageBinId, source.sourceBinId, hasBin)) {
      edges.push(massFlowEdge(
        productionRunNodeId(source.productionRun.id),
        productNodeId(data.biocharProduct.id),
        totals,
      ));
    }
  }
  if (data.order) {
    edges.push(edge(`order:${data.order.id}`, deliveryNodeId(data.delivery.id)));
  }
  if (data.biocharProduct && !throughBin(data.biocharProduct.storageBinId, data.delivery.sourceBinId, hasBin)) {
    edges.push(massFlowEdge(
      productNodeId(data.biocharProduct.id),
      deliveryNodeId(data.delivery.id),
      totals,
    ));
  }
  edges.push(massFlowEdge(
    deliveryNodeId(data.delivery.id),
    applicationNodeId(data.application.id),
    totals,
  ));
  edges.push(...buildBinEdges(rollbackBinRoutes(data), totals));
  return edges;
}

/** Render the roll-up's native branch-share value and wet/dry label. */
function massFlowEdge(
  source: string,
  target: string,
  totals: LineageMassTotals,
  massBasis: EdgeMassBasis = "applied",
): Edge {
  const mass = edgeMass(totals, source, target);
  return edge(source, target, {
    mass: {
      value: mass.mass,
      unit: mass.unit,
    },
    wetKg: mass.wetKg,
    dryKg: mass.dryKg,
    // finishEdges: the share mass is dry kg, or wet kg when dry is unknown.
    massFooting: mass.dryKg != null ? "dry" : "wet",
    massLabel: formatMovedMass(mass),
    massBasis,
  });
}

/**
 * A member run's roll-forward as graph records: its upstream block, the
 * product layers drawn from it, and the deliveries that shipped those layers.
 * Node and edge ids match the rollback builders, so merging dedupes them.
 */
export function buildRollForwardGraph(
  rollForward: ChainRunRollForward,
  timeZone: string,
  totals: LineageMassTotals = buildRollForwardMassTotals([rollForward]),
): {
  nodes: LineageGraphNode[];
  edges: Edge[];
} {
  const { source } = rollForward;
  const hasBin = lineageBinPredicate(rollForward);
  const nodes = buildSourceNodes([source]);
  const edges = buildSourceEdges(source, hasBin);
  const runNodeId = productionRunNodeId(source.productionRun.id);
  for (const { product, deliveries, sourceBinId } of rollForward.products) {
    const productId = productNodeId(product.id);
    nodes.push({
      id: productId,
      kind: "biocharProduct",
      code: productCardCode(product),
      shortCode: product.code,
      href: product.href,
      status: product.status,
      date: formatDateOrNull(product.productionDate),
      details: [],
    });
    if (!throughBin(source.productionRun.biocharStorageBinId, sourceBinId, hasBin)) {
      edges.push(massFlowEdge(runNodeId, productId, totals, "recorded"));
    }
    for (const shipped of deliveries) {
      nodes.push(buildDeliveryNode(shipped.delivery, timeZone));
      for (const line of shipped.delivery.lines ?? []) nodes.push(buildOrderNode(line.order));
      if (!throughBin(product.storageBinId, shipped.delivery.sourceBinId, hasBin)) {
        edges.push(massFlowEdge(productId, deliveryNodeId(shipped.delivery.id), totals, "recorded"));
      }
    }
  }
  const routes = rollForwardBinRoutes(rollForward);
  nodes.push(...buildBinNodes(rollForward.bins, routes));
  edges.push(...buildBinEdges(routes, totals));
  return { nodes, edges };
}

/**
 * Every roll-forward record, deduped, with each product's "Drawn from runs"
 * total across member runs. Shared by the Flow chart merge and the map popups.
 */
export function buildRollForwardNodes(
  rollForwards: ChainRunRollForward[],
  timeZone: string,
  totals: LineageMassTotals = buildRollForwardMassTotals(rollForwards),
): LineageGraphNode[] {
  const nodeById = new Map<string, LineageGraphNode>();
  for (const rollForward of rollForwards) {
    for (const node of buildRollForwardGraph(rollForward, timeZone, totals).nodes) {
      if (nodeById.has(node.id)) continue;
      const drawn = totals.nodes.get(node.id);
      if (drawn) node.details = [{ label: "Drawn from runs", value: formatMovedMass(drawn) }];
      nodeById.set(node.id, node);
    }
  }
  return Array.from(nodeById.values());
}

export interface ChainGraphOptions {
  /** Facility zone for delivery instants; other node dates are calendar days. */
  timeZone: string;
  /** Node to ring-highlight (selected via map marker / rail / chip). */
  highlightedNodeId?: string | null;
  /** Batch Flow: application records drill into the rollback. */
  drillApplications?: boolean;
}

/**
 * Graph records as React Flow nodes, unpositioned: the Flow chart lays them
 * out in columns (flow-layout.ts), and the map and sheets read their data.
 */
function toGraph(
  lineageNodes: LineageGraphNode[],
  edges: Edge[],
  options: ChainGraphOptions
): { nodes: Node[]; edges: Edge[] } {
  // Branch shares depend on the full (merged + deduped) edge set, so annotate
  // here: covers both the single-rollback and batch roll-up graphs.
  computeEdgeShareLabels(edges);

  const nodes: Node[] = lineageNodes.map((node) => {
    const style = LINEAGE_NODE_STYLES[node.kind];
    return {
      id: node.id,
      type: "chainNode",
      position: { x: 0, y: 0 },
      data: {
        kind: node.kind,
        label: style.label,
        code: node.code,
        shortCode: node.shortCode,
        icon: style.icon,
        accent: style.accent,
        accentInk: style.accentInk,
        // The record sheet's "View full record"; a click never navigates.
        href: node.href,
        status: node.status,
        date: node.date,
        details: node.details,
        highlighted: node.id === options.highlightedNodeId,
        drillable:
          options.drillApplications === true && node.kind === "application",
        bin: node.bin,
        masses: node.masses,
      } satisfies ChainNodeData,
    };
  });

  return { nodes, edges };
}

export function useChainGraph(
  data: ChainOfCustodyData | undefined,
  options: ChainGraphOptions
) {
  if (!data) {
    return { nodes: [], edges: [] };
  }

  return buildMergedChainGraph(expandProductLineages(data), options);
}

/**
 * Each intake's lead row over every source on the merged graph: one intake
 * drawn by runs in several applications or roll-forwards reads the sum of
 * its runs' draws, never the first run's share.
 */
function withIntakeDrawTotals(nodes: LineageGraphNode[], sources: ChainSourceLineage[]): LineageGraphNode[] {
  const drawn = intakeWetDrawnKg(sources);
  return nodes.map((node) => {
    if (node.kind !== "feedstock") return node;
    const total = drawn.get(node.id.slice("feedstock:".length));
    if (total === undefined) return node;
    // The row sits before "Intake dry mass", as `buildSourceNodes` adds it.
    const rest = node.details.filter((row) => row.label !== INTAKE_DRAWN_LABEL);
    const at = rest.findIndex((row) => row.label === INTAKE_DRY_LABEL);
    const value = laneKg(total);
    const masses = { ...node.masses };
    delete masses[INTAKE_DRAWN_LABEL];
    if (!value) return { ...node, details: rest, masses };
    const row = { label: INTAKE_DRAWN_LABEL, value };
    masses[INTAKE_DRAWN_LABEL] = { wetKg: total, dryKg: null, basis: "recorded" };
    return { ...node, details: at < 0 ? [...rest, row] : [...rest.slice(0, at), row, ...rest.slice(at)], masses };
  });
}

/**
 * Batch roll-up Flow: the member applications' lineage graphs merged into one
 * fan-out (plan decision 2). Nodes and edges dedupe by id, so a production
 * run / lot / feedstock shared by several applications appears once with all
 * its downstream branches attached.
 *
 * Member runs' roll-forwards merge in last and only add what the rollbacks
 * lack, so applied masses are never summed with drawn or shipped masses.
 */
function buildMergedChainGraph(
  lineages: ChainOfCustodyData[] | undefined,
  options: ChainGraphOptions,
  rollForwards: ChainRunRollForward[] = [],
) {
  if ((!lineages || lineages.length === 0) && rollForwards.length === 0) {
    return { nodes: [], edges: [] };
  }

  lineages = (lineages ?? []).flatMap(expandProductLineages);
  const totals = buildRollbackMassTotals(lineages);
  const nodeById = new Map<string, LineageGraphNode>();
  const edgeById = new Map<string, Edge>();
  for (const lineage of lineages) {
    for (const node of buildLineageNodes(lineage, options.timeZone, totals, "applied")) {
      if (!nodeById.has(node.id)) nodeById.set(node.id, node);
    }
    for (const lineageEdge of buildLineageEdges(lineage, totals)) {
      if (!edgeById.has(lineageEdge.id)) edgeById.set(lineageEdge.id, lineageEdge);
    }
  }

  const forwardTotals = buildRollForwardMassTotals(rollForwards);
  for (const node of buildRollForwardNodes(rollForwards, options.timeZone, forwardTotals)) {
    if (!nodeById.has(node.id)) nodeById.set(node.id, node);
  }
  // Roll-forward shipments are per-run shares, so two member runs feeding one
  // product sum on its delivery edge. They never sum into a rollback edge.
  for (const rollForward of rollForwards) {
    for (const rollForwardEdge of buildRollForwardGraph(rollForward, options.timeZone, forwardTotals).edges) {
      const existing = edgeById.get(rollForwardEdge.id);
      edgeById.set(rollForwardEdge.id, existing ? mergeFlowKeys(existing, rollForwardEdge) : rollForwardEdge);
    }
  }

  // A bin edge totals every rollback and roll-forward hop together: a draw
  // only a roll-forward carries still counts on a link the rollback drew, and
  // a product applied in part keeps its recorded draw and shipment beside
  // the applied share (bin-routes.ts `totalBinRoutes`).
  const routes = [
    ...lineages.flatMap(rollbackBinRoutes),
    ...rollForwards.flatMap(rollForwardBinRoutes),
  ];
  const binTotals = totalBinRoutes(routes);
  const byLine = Map.groupBy(routes, route => route.lineId);
  const massRoutes = new Set(routes.filter(route => route.mass).map(route => flowEdgeId(route.from, route.to)));
  for (const [id, total] of binTotals) {
    if (edgeById.has(id)) edgeById.set(id, binEdgeOf(total));
  }

  // Keep distinct withdrawals visible even when two orders share the same bin.
  const trips = new Map([
    ...lineages.map(lineage => [lineage.delivery.id, lineage.delivery] as const),
    ...rollForwards.flatMap(forward => forward.products.flatMap(product =>
      product.deliveries.map(({ delivery }) => [delivery.id, delivery] as const))),
  ]);
  for (const trip of trips.values()) {
    const target = deliveryNodeId(trip.id);
    for (const line of trip.lines ?? []) {
      const bin = storageBinNodeId(line.binId);
      const key = flowEdgeId(bin, target);
      const contribution = totalBinRoutes(byLine.get(line.id) ?? []).get(key);
      const orderEdge = edge(`order:${line.order.id}`, target);
      edgeById.set(orderEdge.id, orderEdge);
      if (!contribution) {
        // A sibling in another bin can have a context-only route with no stock share.
        if (!massRoutes.has(key)) edgeById.delete(key);
        continue;
      }
      if (!nodeById.has(bin)) continue;
      const withdrawal = binEdgeOf(contribution);
      if (trip.lines?.filter(sibling => sibling.binId === line.binId).length !== 1) {
        edgeById.delete(key);
        withdrawal.id = `${key}:${line.id}`;
        withdrawal.data = { ...withdrawal.data, orderCode: line.order.code };
      }
      edgeById.set(withdrawal.id, withdrawal);
    }
  }

  const edges = Array.from(edgeById.values());
  return toGraph(
    withBinFlowDetails(withIntakeDrawTotals(Array.from(nodeById.values()), [
      ...lineages.flatMap((lineage) => resolveChainSources(lineage)),
      ...rollForwards.map((rollForward) => rollForward.source),
    ]), edges),
    edges,
    { ...options, drillApplications: true }
  );
}

export function useBatchChainGraph(
  lineages: ChainOfCustodyData[] | undefined,
  rollForwards: ChainRunRollForward[] | undefined,
  options: ChainGraphOptions,
) {
  return buildMergedChainGraph(lineages, options, rollForwards);
}
