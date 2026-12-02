/**
 * Storage bins on the lineage graph: which record hops pass through a bin, and
 * the mass each bin edge carries. Pure, shared by the mass totals and the Flow
 * graph builder so both route a hop the same way.
 *
 * A hop is routed through a bin only when the payload names the bin and holds
 * its record (`bins`); otherwise the graph keeps the direct record edge.
 *
 * - Edges into a bin carry what the upstream record put there: an intake only
 *   the wet kg this lineage's runs drew from it (derived from the bin's draw
 *   method, so the edge stays inferred), a run its whole recorded output, a
 *   product its whole recorded placement (wet product, dry biochar).
 * - Edges out of a bin carry the hop they route, on that hop's basis: a run's
 *   recorded draw from a feedstock bin; the applied share (rollback) or the
 *   recorded draw / shipped share (roll-forward) for products and deliveries.
 *
 * Each route also names the record hop it carries (`flowKey`), so the lineage
 * walk can pass through a bin without joining every record that shares it.
 */
import type { ChainOfCustodyData, ChainSourceLineage } from "@/data-access/chain-of-custody";
import type { ChainRunRollForward } from "@/data-access/chain-of-custody-roll-forward";
import { kgToTonnes, tonnesToKg } from "@/lib/calculations/unit-conversions";
import { sumNullable } from "@/lib/nullable-sum";
import { resolveChainSources } from "./sources";

export const storageBinNodeId = (id: string) => `storage-bin:${id}`;
export const feedstockNodeId = (id: string) => `feedstock:${id}`;
const STORAGE_BIN_NODE_PREFIX = "storage-bin:";
export const isStorageBinNodeId = (nodeId: string) => nodeId.startsWith(STORAGE_BIN_NODE_PREFIX);

// Kept beside the bin helpers so this module does not import the totals module back.
const runNodeId = (id: string) => `production-run:${id}`;
const productNodeIdOf = (id: string) => `biochar-product:${id}`;
const deliveryNodeIdOf = (id: string) => `delivery:${id}`;
const edgeIdOf = (from: string, to: string) => `${from}->${to}`;

/** The record hop a route carries; a terminal key (`X>`) is material still in the bin. */
export const flowKey = (from: string, to = "") => `${from}>${to}`;

export type BinRouteBasis = "applied" | "recorded";
export type BinRouteUnit = "kg" | "tDry";

interface MassPair {
  wet: number | null;
  dry: number | null;
}

export interface BinRoute {
  from: string;
  to: string;
  flowKey: string;
  inferred: boolean;
  basis: BinRouteBasis;
  /** `kg`: wet and dry kg. `tDry`: wet kg and dry tonnes, like the shipment edges. */
  unit: BinRouteUnit;
  /** Absent: the route only adds its flow key. Null figures are unknown. */
  mass?: MassPair;
  /** A fact counted once however many lineages carry it; null = every lineage adds. */
  dedupe?: string | null;
  /** A recorded shipment's dry kg, kept exact when it is the edge's only share. */
  recordedDryKg?: number;
  /** Feedstock lane: wet kg only, dry is never recorded there. */
  wetOnly?: boolean;
  /**
   * Dry biochar only: an applied share's wet figure is the product's wet
   * (blend ingredients and added water included), which never sat in the
   * biochar bin.
   */
  dryOnly?: boolean;
}

export interface BinEdgeTotal {
  from: string;
  to: string;
  inferred: boolean;
  basis: BinRouteBasis;
  unit: BinRouteUnit;
  wetKg: number | null;
  dryKg: number | null;
  /** Branch-share value in the edge's unit: dry, or wet when dry is unknown (kg edges). */
  mass: number | null;
  footing: "dry" | "wet" | null;
  flowKeys: string[];
  wetOnly: boolean;
  dryOnly: boolean;
}

export type BinFlowSide = MassPair & { known: boolean };

export interface BinFlow {
  /** What the drawn records put into the bin: always recorded facts. */
  in: BinFlowSide;
  /**
   * What they took out, per basis: applied shares and recorded draws or
   * shipments never sum into one figure.
   */
  out: Partial<Record<BinRouteBasis, BinFlowSide>>;
}

/** The edge figures a bin's flow reads: a bin edge total, or a drawn edge's data. */
export interface BinFlowEdge {
  from: string;
  to: string;
  wetKg: number | null;
  dryKg: number | null;
  basis: BinRouteBasis;
}

type HasBin = (binId: string | null | undefined) => binId is string;

function binPredicate(bins: ChainOfCustodyData["bins"]): HasBin {
  const ids = new Set((bins ?? []).map((bin) => bin.id));
  return (binId): binId is string => !!binId && ids.has(binId);
}

/**
 * Whether a hop is drawn through a bin (else the direct record edge stays):
 * the bin is named and its record is on the payload (a rollback or a
 * roll-forward).
 */
export function lineageBinPredicate(data: Pick<ChainOfCustodyData, "bins">): HasBin {
  return binPredicate(data.bins);
}

/** Feedstock bins in, the run's output bin out: the same in a rollback and a roll-forward. */
function runBlockRoutes(source: ChainSourceLineage, hasBin: HasBin): BinRoute[] {
  const routes: BinRoute[] = [];
  const run = runNodeId(source.productionRun.id);
  for (const feedstock of source.feedstocks) {
    if (!hasBin(feedstock.storageBinId)) continue;
    const bin = storageBinNodeId(feedstock.storageBinId);
    const key = flowKey(feedstockNodeId(feedstock.id), run);
    routes.push(
      { from: feedstockNodeId(feedstock.id), to: bin, flowKey: key, inferred: true, basis: "recorded", unit: "kg",
        mass: { wet: feedstock.wetMassUsedKg, dry: null }, dedupe: key, wetOnly: true },
      { from: bin, to: run, flowKey: key, inferred: false, basis: "recorded", unit: "kg", wetOnly: true },
    );
  }
  for (const draw of source.feedstockDraws ?? []) {
    if (!hasBin(draw.binId)) continue;
    const bin = storageBinNodeId(draw.binId);
    routes.push({ from: bin, to: run, flowKey: flowKey("", run), inferred: false, basis: "recorded", unit: "kg",
      mass: { wet: draw.wetMassKg, dry: null }, dedupe: edgeIdOf(bin, run), wetOnly: true });
  }
  const outputBin = source.productionRun.biocharStorageBinId;
  if (hasBin(outputBin)) {
    const bin = storageBinNodeId(outputBin);
    routes.push({ from: run, to: bin, flowKey: flowKey(run), inferred: false, basis: "recorded", unit: "kg",
      mass: { wet: source.productionRun.biocharOutputKg ?? null, dry: source.productionRun.biocharDryMassKg },
      dedupe: edgeIdOf(run, bin) });
  }
  return routes;
}

/**
 * The hop into a bin that a downstream draw names. Normally the upstream
 * record's own bin (key only, its mass is already counted); a different bin
 * would mean material moved between bins, which no record holds, so that
 * edge's mass stays unknown.
 */
function intoBinRoute(from: string, ownBinId: string | null | undefined, binId: string, key: string): BinRoute {
  const bin = storageBinNodeId(binId);
  return ownBinId === binId
    ? { from, to: bin, flowKey: key, inferred: false, basis: "recorded", unit: "kg" }
    : { from, to: bin, flowKey: key, inferred: false, basis: "recorded", unit: "kg",
        mass: { wet: null, dry: null }, dedupe: edgeIdOf(from, bin) };
}

function placementRoute(
  product: NonNullable<ChainOfCustodyData["biocharProduct"]>,
  hasBin: HasBin,
): BinRoute[] {
  if (!hasBin(product.storageBinId)) return [];
  const from = productNodeIdOf(product.id);
  const bin = storageBinNodeId(product.storageBinId);
  return [{ from, to: bin, flowKey: flowKey(from), inferred: false, basis: "recorded", unit: "kg",
    mass: { wet: product.placedWetMassKg ?? null, dry: product.placedDryBiocharKg ?? null }, dedupe: edgeIdOf(from, bin) }];
}

/** One expanded rollback slice (one application × product) as bin routes. */
export function rollbackBinRoutes(lineage: ChainOfCustodyData): BinRoute[] {
  const hasBin = lineageBinPredicate(lineage);
  const routes: BinRoute[] = [];
  const sources = resolveChainSources(lineage);
  const product = lineage.biocharProduct;
  for (const source of sources) {
    routes.push(...runBlockRoutes(source, hasBin));
    if (!product || !hasBin(source.sourceBinId)) continue;
    const run = runNodeId(source.productionRun.id);
    const key = flowKey(run, productNodeIdOf(product.id));
    routes.push(
      intoBinRoute(run, source.productionRun.biocharStorageBinId, source.sourceBinId, key),
      { from: storageBinNodeId(source.sourceBinId), to: productNodeIdOf(product.id), flowKey: key, inferred: false,
        basis: "applied", unit: "kg", mass: { wet: null, dry: source.allocatedDryMassKg }, dryOnly: true },
    );
  }
  if (!product) return routes;
  routes.push(...placementRoute(product, hasBin));
  const binId = lineage.delivery.sourceBinId;
  if (hasBin(binId)) {
    const from = productNodeIdOf(product.id);
    const to = deliveryNodeIdOf(lineage.delivery.id);
    const key = flowKey(from, to);
    const appliedWetTonnes = lineage.application.biocharAppliedTons ?? null;
    routes.push(
      intoBinRoute(from, product.storageBinId, binId, key),
      { from: storageBinNodeId(binId), to, flowKey: key, inferred: false, basis: "applied", unit: "tDry",
        mass: {
          wet: appliedWetTonnes == null ? null : tonnesToKg(appliedWetTonnes),
          dry: lineage.application.biocharAppliedDryTons,
        } },
    );
  }
  return routes;
}

/** A member run's roll-forward as bin routes (recorded draws and shipped shares). */
export function rollForwardBinRoutes(rollForward: ChainRunRollForward): BinRoute[] {
  const hasBin = lineageBinPredicate(rollForward);
  const { source } = rollForward;
  const run = runNodeId(source.productionRun.id);
  const routes = runBlockRoutes(source, hasBin);
  for (const entry of rollForward.products) {
    const product = productNodeIdOf(entry.product.id);
    if (hasBin(entry.sourceBinId)) {
      const key = flowKey(run, product);
      routes.push(
        intoBinRoute(run, source.productionRun.biocharStorageBinId, entry.sourceBinId, key),
        { from: storageBinNodeId(entry.sourceBinId), to: product, flowKey: key, inferred: false, basis: "recorded",
          unit: "kg", mass: { wet: entry.drawnWetMassKg, dry: entry.drawnDryMassKg }, dedupe: key },
      );
    }
    routes.push(...placementRoute(entry.product, hasBin));
    for (const shipped of entry.deliveries) {
      const binId = shipped.delivery.sourceBinId;
      if (!hasBin(binId)) continue;
      const to = deliveryNodeIdOf(shipped.delivery.id);
      const key = flowKey(product, to);
      routes.push(
        intoBinRoute(product, entry.product.storageBinId, binId, key),
        { from: storageBinNodeId(binId), to, flowKey: key, inferred: false, basis: "recorded", unit: "tDry",
          mass: { wet: shipped.wetMassKg, dry: kgToTonnes(shipped.dryMassKg) },
          recordedDryKg: shipped.dryMassKg, dedupe: `${run}|${key}` },
      );
    }
  }
  return routes;
}

function sortedSum(values: Array<number | null>): number | null {
  // A stable order keeps floating-point totals independent of lineage order.
  return sumNullable(
    values.filter((value): value is number => value != null && Number.isFinite(value)).sort((a, b) => a - b),
  );
}

/** Sums each bin edge's contributions (each deduped fact once) and unions its flow keys. */
export function totalBinRoutes(routes: readonly BinRoute[]): Map<string, BinEdgeTotal> {
  const grouped = new Map<string, BinRoute[]>();
  for (const route of routes) {
    const id = edgeIdOf(route.from, route.to);
    grouped.set(id, [...(grouped.get(id) ?? []), route]);
  }
  const totals = new Map<string, BinEdgeTotal>();
  for (const [id, members] of grouped) {
    const seen = new Set<string>();
    const counted = members.filter((route) => {
      if (!route.mass) return false;
      if (route.dedupe == null) return true;
      if (seen.has(route.dedupe)) return false;
      seen.add(route.dedupe);
      return true;
    });
    const [first] = counted.length ? counted : members;
    const wet = sortedSum(counted.map((route) => route.mass!.wet));
    const dryInUnit = sortedSum(counted.map((route) => route.mass!.dry));
    const dryKg = first.unit === "tDry"
      ? (counted.length === 1 && counted[0].recordedDryKg != null
          ? counted[0].recordedDryKg
          : dryInUnit == null ? null : tonnesToKg(dryInUnit))
      : dryInUnit;
    const mass = first.unit === "tDry" ? dryInUnit : (dryInUnit ?? wet);
    totals.set(id, {
      from: first.from,
      to: first.to,
      inferred: members.some((route) => route.inferred),
      basis: first.basis,
      unit: first.unit,
      wetKg: wet,
      dryKg,
      mass,
      footing: mass == null ? null : dryInUnit != null ? "dry" : "wet",
      flowKeys: [...new Set(members.map((route) => route.flowKey))].sort(),
      wetOnly: members.every((route) => route.wetOnly === true),
      dryOnly: members.every((route) => route.dryOnly === true),
    });
  }
  return totals;
}

function strictSum(values: Array<number | null>): number | null {
  if (values.length === 0 || values.some((value) => value == null)) return null;
  return sortedSum(values);
}

/**
 * Each bin's in and out over a set of edges, each edge counted once (pass the
 * deduped edge set); a figure is null when any edge lacks it.
 */
export function binFlows(edges: Iterable<BinFlowEdge>): Map<string, BinFlow> {
  const flows = new Map<string, { in: BinFlowEdge[]; out: BinFlowEdge[] }>();
  const entry = (id: string) => flows.get(id) ?? flows.set(id, { in: [], out: [] }).get(id)!;
  for (const edge of edges) {
    if (isStorageBinNodeId(edge.to)) entry(edge.to).in.push(edge);
    if (isStorageBinNodeId(edge.from)) entry(edge.from).out.push(edge);
  }
  const side = (members: BinFlowEdge[]): BinFlowSide => ({
    wet: strictSum(members.map((edge) => edge.wetKg)),
    dry: strictSum(members.map((edge) => edge.dryKg)),
    known: members.length > 0,
  });
  return new Map([...flows].map(([id, { in: into, out }]) => {
    const byBasis: BinFlow["out"] = {};
    for (const basis of ["applied", "recorded"] as const) {
      const members = out.filter((edge) => edge.basis === basis);
      if (members.length > 0) byBasis[basis] = side(members);
    }
    return [id, { in: side(into), out: byBasis }];
  }));
}
