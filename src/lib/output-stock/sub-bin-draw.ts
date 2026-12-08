/**
 * Which sub-bins of a split bin a load reaches, for the form's reading rows.
 *
 * The planner (`planOutputStock`, kind `ordered`) is the authority and works in
 * exact rationals. This walk only decides which rows to show: every sub-bin
 * except the last is emptied at its moisture, so a row appears once the weight
 * passes what the sub-bins before it hold wet. A typed reading sets a
 * sub-bin's wet content; until then its estimate stands in, so the rows move
 * as the operator types.
 */

import { compare, decimal, divide, multiply, rational, subtract } from './exact';
import { estimateStock, type LayerMoistureBasis } from './moisture-estimate';

const PERCENT = 100;
/** Decimals a form figure keeps when replayed through the exact ledger. */
const LEDGER_DECIMALS = 9;
/** A percent as stored: at most six decimals (the moisture fields' own limit). */
const STORED_PERCENT = /^\d+(\.\d{1,6})?$/;
/**
 * Floating-point slack only: the planner closes a sub-bin at its exact wet
 * content and no further, so a load even a gram over reaches the next row.
 */
const CLOSE_TOLERANCE_KG = 1e-6;

/** What the walk needs to know about one sub-bin. */
export interface SubBinCapacity {
  layerId: string;
  solidsKg: number;
  /** The sub-bin's estimated moisture; null when nothing dates it. */
  estimatedMoisturePercent: number | null;
}

export interface SubBinRow {
  layerId: string;
  /** True when the load empties this sub-bin and carries on to the next. */
  emptied: boolean;
  /** Wet mass the load takes from this sub-bin; null while its moisture is unknown. */
  wetKg: number | null;
}

export interface SubBinRowPlan {
  /** One row per sub-bin the load reaches, in drain order. */
  rows: SubBinRow[];
  /** Ordered sub-bins the load is used up before reaching; empty until the walk completes. */
  unreached: string[];
  /** Wet mass left over once every ordered sub-bin is emptied. */
  shortfallWetKg: number;
  /** False while the weight or a moisture it depends on is still missing. */
  complete: boolean;
}

export type SubBinReadings = Readonly<Record<string, number | null | undefined>>;

function usablePercent(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value < PERCENT ? value : null;
}

/** The rows a load of `loadWetKg` reaches, draining `ordered` in order. */
export function planSubBinRows(ordered: readonly SubBinCapacity[], readings: SubBinReadings, loadWetKg: number | null | undefined): SubBinRowPlan {
  const rows: SubBinRow[] = [];
  const first = ordered[0];
  if (!first) return { rows, unreached: [], shortfallWetKg: 0, complete: false };
  // Any load starts in the first sub-bin, so its row shows before the weight does.
  if (typeof loadWetKg !== 'number' || !Number.isFinite(loadWetKg) || loadWetKg <= 0) {
    return { rows: [{ layerId: first.layerId, emptied: false, wetKg: null }], unreached: [], shortfallWetKg: 0, complete: false };
  }
  let remaining = loadWetKg;
  for (const [index, subBin] of ordered.entries()) {
    const moisture = usablePercent(readings[subBin.layerId]) ?? usablePercent(subBin.estimatedMoisturePercent);
    if (moisture === null) {
      rows.push({ layerId: subBin.layerId, emptied: false, wetKg: null });
      return { rows, unreached: [], shortfallWetKg: 0, complete: false };
    }
    const wetContentKg = subBin.solidsKg / (1 - moisture / PERCENT);
    if (remaining <= wetContentKg + CLOSE_TOLERANCE_KG) {
      rows.push({ layerId: subBin.layerId, emptied: false, wetKg: remaining });
      return { rows, unreached: ordered.slice(index + 1).map(s => s.layerId), shortfallWetKg: 0, complete: true };
    }
    rows.push({ layerId: subBin.layerId, emptied: true, wetKg: wetContentKg });
    remaining -= wetContentKg;
  }
  return { rows, unreached: [], shortfallWetKg: remaining, complete: true };
}

/** The draw's sources once every reached sub-bin has a reading, else null. */
export function subBinSources(plan: SubBinRowPlan, readings: SubBinReadings): { layerId: string; moisturePercent: number }[] | null {
  const sources = plan.rows.map(row => ({ layerId: row.layerId, moisturePercent: usablePercent(readings[row.layerId]) }));
  return sources.length && sources.every(s => s.moisturePercent !== null)
    ? sources.map(s => ({ layerId: s.layerId, moisturePercent: s.moisturePercent! }))
    : null;
}

/** Oldest first without an operator order; otherwise the ticked sub-bins still in the bin, in that order. */
export function orderSubBins<T extends { layerId: string }>(subBins: readonly T[], order: readonly string[] | null): T[] {
  if (!order) return [...subBins];
  const byId = new Map(subBins.map(subBin => [subBin.layerId, subBin]));
  return order.flatMap(id => byId.get(id) ?? []);
}

/** One step up (-1) or down (1), or a drop at a position. Out-of-range moves leave the order as it is. */
export function moveSubBin(order: readonly string[], layerId: string, move: -1 | 1 | { to: number }): string[] {
  const from = order.indexOf(layerId);
  const to = typeof move === 'number' ? from + move : move.to;
  if (from < 0 || to < 0 || to >= order.length || to === from) return [...order];
  const next = order.filter(id => id !== layerId);
  next.splice(to, 0, layerId);
  return next;
}

/**
 * The solids a planned load takes from each sub-bin it reaches: an emptied
 * sub-bin gives all it holds, the last one the load's remaining wet mass at
 * its moisture. Null while the walk is incomplete, since the take is unknown.
 */
export function drawnSolidsByLayer(ordered: readonly SubBinCapacity[], readings: SubBinReadings, plan: SubBinRowPlan): Record<string, number> | null {
  if (!plan.complete) return null;
  const drawn: Record<string, number> = {};
  for (const row of plan.rows) {
    const subBin = ordered.find(s => s.layerId === row.layerId);
    const moisture = usablePercent(readings[row.layerId]) ?? usablePercent(subBin?.estimatedMoisturePercent);
    if (!subBin || moisture === null || row.wetKg === null) return null;
    drawn[row.layerId] = row.emptied ? subBin.solidsKg : Math.min(subBin.solidsKg, row.wetKg * (1 - moisture / PERCENT));
  }
  return drawn;
}

/** What one load takes from one sub-bin: its solids, its wet mass, and the reading it was drawn at. */
export interface SubBinTake { solidsKg: number; wetKg: number; moisturePercent: number | null }

/** What a planned load takes from each sub-bin it reaches; null while the walk is incomplete. */
export function takesByLayer(ordered: readonly SubBinCapacity[], readings: SubBinReadings, plan: SubBinRowPlan): Record<string, SubBinTake> | null {
  const solids = drawnSolidsByLayer(ordered, readings, plan);
  if (!solids || plan.rows.some(row => row.wetKg === null)) return null;
  return Object.fromEntries(plan.rows.map(row => [row.layerId, {
    solidsKg: solids[row.layerId], wetKg: row.wetKg!,
    moisturePercent: usablePercent(readings[row.layerId]) ?? usablePercent(ordered.find(s => s.layerId === row.layerId)?.estimatedMoisturePercent),
  }]));
}

/**
 * What a draw posted at one moisture takes, as the save posts it again: the
 * bin's draw order, every sub-bin it reaches at that moisture.
 */
export function takesAtOneMoisture(subBins: readonly { layerId: string; solidsKg: number }[], wetKg: number, moisturePercent: number): Record<string, SubBinTake> | null {
  const capacities = subBins.map(s => ({ layerId: s.layerId, solidsKg: s.solidsKg, estimatedMoisturePercent: moisturePercent }));
  const readings = Object.fromEntries(subBins.map(s => [s.layerId, moisturePercent]));
  return takesByLayer(capacities, readings, planSubBinRows(capacities, readings, wetKg));
}

/** A form figure as an exact decimal for the ledger's replay (sub-gram float noise rounded away). */
const exactKg = (kg: number) => decimal(Math.max(0, kg).toFixed(LEDGER_DECIMALS));

/**
 * A reading the ledger can take: a stored percent (at most six decimals, below
 * 100). A draft with more precision stays out of the replay; the moisture
 * field reports it.
 */
const ledgerReading = (percent: number | null) =>
  percent !== null && Number.isFinite(percent) && percent >= 0 && percent < PERCENT && STORED_PERCENT.test(String(percent)) ? percent : null;

/**
 * The sub-bin's wet stock and moisture as the ledger holds them, seeded
 * separately: the moisture as the layer's basis, then the wet balance reached
 * by a step that takes wet mass and no solids, so the basis stays until a
 * draw re-estimates it. Without a known moisture the wet balance is the basis.
 */
function seededBasis(subBin: { layerId: string; placedAt: string; solidsKg: number; wetEstimateKg: number | null; moisturePercent: number | null }) {
  if (subBin.wetEstimateKg === null || subBin.wetEstimateKg <= 0) return { recorded: null, removals: [] };
  const solids = exactKg(subBin.solidsKg);
  const wet = exactKg(subBin.wetEstimateKg);
  const reading = ledgerReading(subBin.moisturePercent);
  if (reading === null) return { recorded: { solidsKg: solids, wetKg: wet }, removals: [] };
  const fraction = subtract(rational(BigInt(1)), divide(decimal(String(reading)), rational(BigInt(PERCENT))));
  // A recorded balance at the basis moisture large enough to step down to the wet balance.
  const atBasis = compare(multiply(wet, fraction), solids) > BigInt(0) ? multiply(wet, fraction) : solids;
  const recordedWet = divide(atBasis, fraction);
  return {
    recorded: { solidsKg: atBasis, wetKg: recordedWet },
    removals: [{ wetKg: subtract(recordedWet, wet), solidsKg: solids, sequence: BigInt(0) }],
  };
}

/**
 * The sub-bins as a later load on the same delivery finds them: the earlier
 * loads, in list order, are replayed through the stock ledger's own wet rule
 * (`estimateStock`): each takes its wet mass off the wet stock, and when that
 * would leave less wet mass than solids, what stays is re-estimated at that
 * load's reading. A sub-bin they emptied is gone.
 */
export function afterEarlierDraws<T extends { layerId: string; placedAt: string; solidsKg: number; dryMassKg: number; wetEstimateKg: number | null; moisturePercent: number | null }>(
  subBins: readonly T[],
  earlier: readonly Readonly<Record<string, SubBinTake>>[] = [],
): T[] {
  return subBins.flatMap(subBin => {
    const takes = earlier.flatMap(load => (load[subBin.layerId] && load[subBin.layerId].solidsKg > 0 ? [load[subBin.layerId]] : []));
    if (takes.length === 0) return [subBin];
    const solidsKg = subBin.solidsKg - takes.reduce((sum, take) => sum + take.solidsKg, 0);
    if (solidsKg <= CLOSE_TOLERANCE_KG) return [];
    const seed = seededBasis(subBin);
    let left = subBin.solidsKg;
    const basis: LayerMoistureBasis = {
      layerId: subBin.layerId, placedAt: subBin.placedAt, remainingSolidsKg: exactKg(solidsKg),
      recorded: seed.recorded,
      readings: [],
      removals: [...seed.removals, ...takes.map((take, i) => {
        left -= take.solidsKg;
        return { wetKg: exactKg(take.wetKg), solidsKg: exactKg(left), moisturePercent: ledgerReading(take.moisturePercent),
          occurredAt: subBin.placedAt, kind: 'delivery', sequence: BigInt(i + 1) };
      })],
    };
    const estimate = estimateStock([basis], subBin.placedAt);
    return [{ ...subBin, solidsKg, dryMassKg: subBin.dryMassKg * (solidsKg / subBin.solidsKg),
      wetEstimateKg: estimate.wetKg, moisturePercent: estimate.moisturePercent ?? subBin.moisturePercent }];
  });
}
