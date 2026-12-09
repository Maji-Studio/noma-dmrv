import { MASS_KG_STORAGE_DECIMALS, MASS_KG_STORAGE_INCREMENT } from "@/config/numeric-storage";
import { formatVisibleMassKg } from "@/lib/format-utils";
import { wholeStockDrawKg } from "@/lib/stock-overdraw";

/** One order's fields on a delivery, as far as the prefill reads them. */
export interface LineDraft {
  binId: string;
  wetMassKg: number | null;
  /** The operator typed the wet mass (even a value equal to an earlier prefill); it is never overwritten. */
  massTyped: boolean;
}

export interface PrefillContext {
  /** The line's order and the wet mass still open on it before this delivery; null until one is picked. */
  order: { code: string; openKg: number } | null;
  /** Every product bin that holds the order's formulation, with the wet mass each holds now (null when unknown). */
  bins: readonly { id: string; wetKg: number | null }[];
  /** Wet balance from the last preceding draw on each bin, including any moisture re-estimate. */
  plannedWetKg?: Readonly<Record<string, number | null>>;
  /** Wet mass the other lines of this delivery still draw, by bin id, beyond what is already posted. */
  drawnByOtherLinesKg: Readonly<Record<string, number>>;
}

/** The wet mass still open on an order before this delivery. */
export const openKgOf = (order: { quantityKg: number; totalDeliveredKg: number }) => Math.max(0, order.quantityKg - order.totalDeliveredKg);

const binLeftKg = (context: PrefillContext, binId: string) => {
  if (context.plannedWetKg && binId in context.plannedWetKg) return context.plannedWetKg[binId] ?? 0;
  const bin = context.bins.find((candidate) => candidate.id === binId);
  return bin ? Math.max(0, (bin.wetKg ?? 0) - (context.drawnByOtherLinesKg[binId] ?? 0)) : 0;
};

/**
 * The bin and wet mass a line starts with once its order is picked. The bin is
 * preselected when exactly one bin of the order's product has stock left. The
 * wet mass is the smaller of what is open on the order and what the bin holds,
 * at stored kilogram precision. A bin the operator picked is kept, and a wet
 * mass the operator typed is never overwritten: only an empty field, or one
 * still holding a value this function wrote, is refilled.
 */
export function prefillLine(current: LineDraft, context: PrefillContext): LineDraft {
  if (!context.order) return current;
  const withStock = context.bins.filter((bin) => binLeftKg(context, bin.id) > 0);
  const binId = current.binId || (withStock.length === 1 ? withStock[0].id : "");
  if (current.massTyped && current.wetMassKg != null) return { ...current, binId };
  const kg = binId ? Math.min(context.order.openKg, binLeftKg(context, binId)) : 0;
  return { binId, wetMassKg: kg > 0 ? wholeStockDrawKg(kg) : null, massTyped: false };
}

interface DraftLine {
  id?: string;
  storageLocationId: string;
  deliveredWetMassKg?: unknown;
}

/**
 * What the other lines of a delivery draw from each bin beyond the stock already
 * posted: a new line its whole mass, a saved line only its change, and a saved
 * line taken off the delivery gives its mass back. The bins' current stock
 * already excludes every saved draw, so a saved draw is never counted twice.
 */
export function unpostedDrawsByBin(
  lines: readonly DraftLine[],
  index: number,
  savedLines: readonly { id: string; storageLocationId: string; deliveredWetMassKg: number }[],
): Record<string, number> {
  const drawn: Record<string, number> = {};
  const add = (binId: string, kg: number) => { drawn[binId] = (drawn[binId] ?? 0) + kg; };
  lines.forEach((line, i) => {
    if (i >= index || !line.storageLocationId) return;
    const saved = line.id ? savedLines.find((candidate) => candidate.id === line.id) : undefined;
    add(line.storageLocationId, (Number(line.deliveredWetMassKg) || 0) - (saved?.deliveredWetMassKg ?? 0));
  });
  const kept = new Set(lines.flatMap((line) => (line.id ? [line.id] : [])));
  for (const saved of savedLines) if (!kept.has(saved.id)) add(saved.storageLocationId, -saved.deliveredWetMassKg);
  return drawn;
}

/** A mass in whole storage increments, so float noise never decides a comparison. */
const increments = (kg: number) => Math.round(kg / MASS_KG_STORAGE_INCREMENT);
const fromIncrements = (count: number) => Number((count * MASS_KG_STORAGE_INCREMENT).toFixed(MASS_KG_STORAGE_DECIMALS));

/** The line under the wet mass: what is left on the order, or what stays open after this line. Compared, and a balance too small for the usual precision shown, at stored precision. */
export function lineOrderHint(order: PrefillContext["order"], wetMassKg: number | null | undefined): string | undefined {
  if (!order) return undefined;
  const open = increments(order.openKg);
  if (wetMassKg == null || wetMassKg <= 0) return `${formatVisibleMassKg(fromIncrements(open))} left on ${order.code}`;
  const load = increments(wetMassKg);
  if (load < open) return `${formatVisibleMassKg(fromIncrements(open - load))} stays open on ${order.code}`;
  if (load === open) return `Completes ${order.code}`;
  return `${formatVisibleMassKg(fromIncrements(load - open))} more than ${order.code} has open`;
}
