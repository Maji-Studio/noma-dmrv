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
 *   product its whole recorded placement (wet product, dry biochar). An intake
 *   runs through its bin only when the run recorded a draw from that bin
 *   (`production_run_feedstock_draws`); otherwise its inferred direct link
 *   stays, since nothing records the bin as the run's source.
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

import {
  deliveryNodeId as deliveryNodeIdOf,
  feedstockNodeId,
  flowEdgeId as edgeIdOf,
  productionRunNodeId as runNodeId,
  productNodeId as productNodeIdOf,
  storageBinNodeId,
} from "./node-ids";

export { feedstockNodeId, storageBinNodeId };
const STORAGE_BIN_NODE_PREFIX = storageBinNodeId("");
export const isStorageBinNodeId = (nodeId: string) => nodeId.startsWith(STORAGE_BIN_NODE_PREFIX);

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
  /** The basis of the figures shown: applied wins where the edge carries both. */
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
  /**
   * An applied edge that also carries recorded draws or shipments (a product
   * applied in part): the recorded figures, kept apart so neither is lost
   * and the two never sum.
   */
  recorded: { wetKg: number | null; dryKg: number | null } | null;
}

export type BinFlowSide = MassPair & { known: boolean };

export interface BinFlow {
  /** What the drawn records put into the bin: always recorded facts. */
  in: BinFlowSide;
  /**
   * What they took out, applied shares and recorded draws or shipments apart
   * (never summed). `recorded` covers every link out when each one carries a
   * recorded figure; otherwise `notApplied` holds only the links with no
   * applied share.
   */
  out: { applied?: BinFlowSide; recorded?: BinFlowSide; notApplied?: BinFlowSide };
}

/** The edge figures a bin's flow reads: a bin edge total, or a drawn edge's data. */
export interface BinFlowEdge {
  from: string;
  to: string;
  wetKg: number | null;
  dryKg: number | null;
  basis: BinRouteBasis;
  /** An applied edge's recorded figures, when it carries both (`BinEdgeTotal.recorded`). */
  recorded?: { wetKg: number | null; dryKg: number | null } | null;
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

/**
 * The feedstock bin an intake reached its run through: the intake's own bin,
 * and only when the run recorded a draw from it. Else null, and the intake
 * keeps its inferred direct link to the run.
 */
export function intakeDrawBin(
  source: Pick<ChainSourceLineage, "feedstockDraws">,
  feedstock: ChainSourceLineage["feedstocks"][number],
  hasBin: HasBin,
): string | null {
  const binId = feedstock.storageBinId;
  if (!hasBin(binId)) return null;
  return (source.feedstockDraws ?? []).some((draw) => draw.binId === binId) ? binId : null;
}

/** Feedstock bins in, the run's output bin out: the same in a rollback and a roll-forward. */
function runBlockRoutes(source: ChainSourceLineage, hasBin: HasBin): BinRoute[] {
  const routes: BinRoute[] = [];
  const run = runNodeId(source.productionRun.id);
  for (const feedstock of source.feedstocks) {
    const binId = intakeDrawBin(source, feedstock, hasBin);
    if (!binId) continue;
    const bin = storageBinNodeId(binId);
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
  if (product) routes.push(...placementRoute(product, hasBin));
  // The delivery's recorded bin stands on its own: with no product allocation
  // the link out of the bin is still drawn, and only the leg into it waits
  // for the product.
  const binId = lineage.delivery.sourceBinId;
  if (hasBin(binId)) {
    const from = product ? productNodeIdOf(product.id) : "";
    const to = deliveryNodeIdOf(lineage.delivery.id);
    const key = flowKey(from, to);
    const appliedWetTonnes = lineage.application.biocharAppliedTons ?? null;
    if (product) routes.push(intoBinRoute(from, product.storageBinId, binId, key));
    routes.push({ from: storageBinNodeId(binId), to, flowKey: key, inferred: false, basis: "applied", unit: "tDry",
      mass: {
        wet: appliedWetTonnes == null ? null : tonnesToKg(appliedWetTonnes),
        dry: lineage.application.biocharAppliedDryTons,
      } });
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

interface MemberTotal {
  wetKg: number | null;
  dryKg: number | null;
  mass: number | null;
  footing: "dry" | "wet" | null;
  unit: BinRouteUnit;
}

/** One basis's contributions to an edge, each deduped fact once; null when none carries mass. */
function totalOf(members: readonly BinRoute[]): MemberTotal | null {
  const seen = new Set<string>();
  const counted = members.filter((route) => {
    if (!route.mass) return false;
    if (route.dedupe == null) return true;
    if (seen.has(route.dedupe)) return false;
    seen.add(route.dedupe);
    return true;
  });
  if (counted.length === 0) return null;
  const unit = counted[0]!.unit;
  const wet = sortedSum(counted.map((route) => route.mass!.wet));
  const dryInUnit = sortedSum(counted.map((route) => route.mass!.dry));
  const dryKg = unit === "tDry"
    ? (counted.length === 1 && counted[0]!.recordedDryKg != null
        ? counted[0]!.recordedDryKg
        : dryInUnit == null ? null : tonnesToKg(dryInUnit))
    : dryInUnit;
  const mass = unit === "tDry" ? dryInUnit : (dryInUnit ?? wet);
  return { wetKg: wet, dryKg, mass, unit, footing: mass == null ? null : dryInUnit != null ? "dry" : "wet" };
}

/**
 * Sums each bin edge's contributions (each deduped fact once) and unions its
 * flow keys. Applied and recorded contributions to one edge (a batch's
 * rollback and roll-forward over a product applied in part) never sum: the
 * edge shows the applied share and keeps the recorded figure beside it.
 * Recorded facts from a rollback and a roll-forward share their dedupe keys,
 * so a draw both carry counts once and a draw only one carries still counts.
 */
export function totalBinRoutes(routes: readonly BinRoute[]): Map<string, BinEdgeTotal> {
  const grouped = new Map<string, BinRoute[]>();
  for (const route of routes) {
    const id = edgeIdOf(route.from, route.to);
    grouped.set(id, [...(grouped.get(id) ?? []), route]);
  }
  const totals = new Map<string, BinEdgeTotal>();
  for (const [id, members] of grouped) {
    const appliedMembers = members.filter((route) => route.basis === "applied");
    const recordedMembers = members.filter((route) => route.basis === "recorded");
    const applied = totalOf(appliedMembers);
    const recorded = totalOf(recordedMembers);
    const first = members[0]!;
    const shown = applied ?? recorded;
    // The lane rule (wet only, dry only) follows the figures shown.
    const shownMembers = applied ? appliedMembers : recorded ? recordedMembers : members;
    totals.set(id, {
      from: first.from,
      to: first.to,
      inferred: members.some((route) => route.inferred),
      basis: applied ? "applied" : recorded ? "recorded" : first.basis,
      unit: shown?.unit ?? first.unit,
      wetKg: shown?.wetKg ?? null,
      dryKg: shown?.dryKg ?? null,
      mass: shown?.mass ?? null,
      footing: shown?.footing ?? null,
      flowKeys: [...new Set(members.map((route) => route.flowKey))].sort(),
      wetOnly: shownMembers.every((route) => route.wetOnly === true),
      dryOnly: shownMembers.every((route) => route.dryOnly === true),
      recorded: applied && recorded ? { wetKg: recorded.wetKg, dryKg: recorded.dryKg } : null,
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
  const side = (members: Array<Pick<BinFlowEdge, "wetKg" | "dryKg">>): BinFlowSide => ({
    wet: strictSum(members.map((edge) => edge.wetKg)),
    dry: strictSum(members.map((edge) => edge.dryKg)),
    known: members.length > 0,
  });
  const recordedOf = (edge: BinFlowEdge) => (edge.basis === "recorded" ? edge : edge.recorded ?? null);
  return new Map([...flows].map(([id, { in: into, out }]) => {
    const byBasis: BinFlow["out"] = {};
    const applied = out.filter((edge) => edge.basis === "applied");
    if (applied.length > 0) byBasis.applied = side(applied);
    const recorded = out.map(recordedOf);
    if (out.length > 0 && recorded.every((figure) => figure !== null)) {
      byBasis.recorded = side(recorded as Array<Pick<BinFlowEdge, "wetKg" | "dryKg">>);
    } else {
      const notApplied = out.filter((edge) => edge.basis === "recorded");
      if (notApplied.length > 0) byBasis.notApplied = side(notApplied);
    }
    return [id, { in: side(into), out: byBasis }];
  }));
}
