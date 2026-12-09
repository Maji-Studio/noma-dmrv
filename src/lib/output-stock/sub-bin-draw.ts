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

import { compare, decimal, divide, multiply, rational, rationalToNumber, readRational, storeRational, subtract, type Rational, type StoredRational } from './exact';
import { floorToGrid } from './planner';
import { estimateStock, type LayerMoistureBasis } from './moisture-estimate';

const PERCENT = 100;
const STORED_PERCENT = /^\d+(\.\d{1,6})?$/;

/** Form numbers may use exponent notation or have more digits than a stored decimal. */
function formDecimal(value: number) {
  const [mantissa, exponent = '0'] = String(value).split('e');
  const [whole, fraction = ''] = mantissa.split('.');
  const places = fraction.length - Number(exponent);
  return rational(BigInt(whole + fraction) * BigInt(10) ** BigInt(Math.max(0, -places)), BigInt(10) ** BigInt(Math.max(0, places)));
}
const solidsOf = (layer: { solidsKg: number; exactSolidsKg?: StoredRational }) =>
  layer.exactSolidsKg ? readRational(layer.exactSolidsKg) : formDecimal(layer.solidsKg);
const solidsFraction = (percent: number) => divide(subtract(decimal(PERCENT), formDecimal(percent)), decimal(PERCENT));

/** What the walk needs to know about one sub-bin. */
export interface SubBinCapacity {
  layerId: string;
  exactSolidsKg?: StoredRational;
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
  takes?: Record<string, SubBinTake>;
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
  const takes: Record<string, SubBinTake> = {};
  let remaining = formDecimal(loadWetKg);
  for (const [index, subBin] of ordered.entries()) {
    const moisture = usablePercent(readings[subBin.layerId]) ?? usablePercent(subBin.estimatedMoisturePercent);
    if (moisture === null) {
      rows.push({ layerId: subBin.layerId, emptied: false, wetKg: null });
      return { rows, unreached: [], shortfallWetKg: 0, complete: false };
    }
    const fraction = solidsFraction(moisture);
    const capacity = solidsOf(subBin);
    const requested = multiply(remaining, fraction);
    const compared = compare(requested, capacity);
    const emptied = compared > BigInt(0);
    const wet = emptied ? divide(capacity, fraction) : remaining;
    const solids = compared < BigInt(0) ? floorToGrid(requested) : capacity;
    const take = subBinTake(solids, wet, moisture);
    takes[subBin.layerId] = take;
    rows.push({ layerId: subBin.layerId, emptied, wetKg: take.wetKg });
    if (!emptied) return { rows, takes, unreached: ordered.slice(index + 1).map(s => s.layerId), shortfallWetKg: 0, complete: true };
    remaining = subtract(remaining, wet);
  }
  return { rows, takes, unreached: [], shortfallWetKg: rationalToNumber(remaining), complete: true };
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

/** The exact figures are carried between rows alongside their display values. */
export interface SubBinTake { solidsKg: number; exactSolidsKg?: StoredRational; wetKg: number; exactWetKg?: StoredRational; moisturePercent: number | null }

function subBinTake(solids: Rational, wet: Rational, moisturePercent: number): SubBinTake {
  return { solidsKg: rationalToNumber(solids), exactSolidsKg: storeRational(solids),
    wetKg: rationalToNumber(wet), exactWetKg: storeRational(wet), moisturePercent };
}

/** Replay a saved single reading in bin order, using the wet planner's unrounded partial take. */
export function takesAtOneMoisture(subBins: readonly Pick<SubBinCapacity, 'layerId' | 'solidsKg' | 'exactSolidsKg'>[], wetKg: number, moisturePercent: number): Record<string, SubBinTake> | null {
  if (usablePercent(moisturePercent) === null || !(wetKg > 0)) return null;
  const fraction = solidsFraction(moisturePercent);
  let left = multiply(formDecimal(wetKg), fraction);
  const takes: Record<string, SubBinTake> = {};
  for (const subBin of subBins) {
    if (left.numerator === BigInt(0)) break;
    const capacity = solidsOf(subBin);
    const solids = compare(left, capacity) < BigInt(0) ? left : capacity;
    const wet = divide(solids, fraction);
    takes[subBin.layerId] = subBinTake(solids, wet, moisturePercent);
    left = subtract(left, solids);
  }
  return takes;
}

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
  const solids = solidsOf(subBin);
  const wet = formDecimal(subBin.wetEstimateKg);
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
  subBins: readonly (T & { exactSolidsKg?: StoredRational })[],
  earlier: readonly Readonly<Record<string, SubBinTake>>[] = [],
): T[] {
  return subBins.flatMap(subBin => {
    const takes = earlier.flatMap(load => load[subBin.layerId] ?? []);
    if (takes.length === 0) return [subBin];
    const seed = seededBasis(subBin);
    let left = solidsOf(subBin);
    const removals = takes.map((take, i) => {
      left = subtract(left, solidsOf(take));
      return { wetKg: take.exactWetKg ? readRational(take.exactWetKg) : formDecimal(take.wetKg), solidsKg: left,
        moisturePercent: ledgerReading(take.moisturePercent), occurredAt: subBin.placedAt, kind: 'delivery' as const, sequence: BigInt(i + 1) };
    });
    if (left.numerator <= BigInt(0)) return [];
    const solidsKg = rationalToNumber(left);
    const basis: LayerMoistureBasis = { layerId: subBin.layerId, placedAt: subBin.placedAt, remainingSolidsKg: left,
      recorded: seed.recorded, readings: [], removals: [...seed.removals, ...removals] };
    const estimate = estimateStock([basis], subBin.placedAt);
    return [{ ...subBin, solidsKg, exactSolidsKg: storeRational(left), dryMassKg: subBin.dryMassKg * (solidsKg / subBin.solidsKg),
      wetEstimateKg: estimate.wetKg, moisturePercent: estimate.moisturePercent ?? subBin.moisturePercent }];
  });
}
