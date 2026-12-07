import { formatMassKg } from "@/lib/format-utils";

/** One order's fields on a delivery, as far as the prefill reads them. */
export interface LineDraft {
  binId: string;
  wetMassKg: number | null;
  /** The wet mass the prefill last wrote; a value that differs from it was typed by the operator. */
  autoWetMassKg: number | null;
}

export interface PrefillContext {
  /** The line's order and the wet mass still open on it before this delivery; null until one is picked. */
  order: { code: string; openKg: number } | null;
  /** The product bins that hold the order's formulation, with the wet mass each holds. */
  bins: readonly { id: string; wetKg: number }[];
  /** Wet mass the other lines of this delivery already draw, by bin id. */
  drawnByOtherLinesKg: Readonly<Record<string, number>>;
}

const binLeftKg = (context: PrefillContext, binId: string) => {
  const bin = context.bins.find((candidate) => candidate.id === binId);
  return bin ? Math.max(0, bin.wetKg - (context.drawnByOtherLinesKg[binId] ?? 0)) : 0;
};

/**
 * The bin and wet mass a line starts with once its order is picked. The bin is
 * preselected when exactly one bin of the order's product has stock left. The
 * wet mass is the smaller of what is open on the order and what the bin holds.
 * A bin the operator picked is kept, and a wet mass the operator typed is
 * never overwritten: only an empty field, or one still holding the value this
 * function wrote, is refilled.
 */
export function prefillLine(current: LineDraft, context: PrefillContext): LineDraft {
  if (!context.order) return current;
  const withStock = context.bins.filter((bin) => binLeftKg(context, bin.id) > 0);
  const binId = current.binId || (withStock.length === 1 ? withStock[0].id : "");
  const typed = current.wetMassKg != null && current.wetMassKg !== current.autoWetMassKg;
  if (typed) return { ...current, binId };
  const kg = binId ? Math.min(context.order.openKg, binLeftKg(context, binId)) : 0;
  const wetMassKg = kg > 0 ? kg : null;
  return { binId, wetMassKg, autoWetMassKg: wetMassKg };
}

/** The line under the wet mass: what is left on the order, or what stays open after this line. */
export function lineOrderHint(order: PrefillContext["order"], wetMassKg: number | null | undefined): string | undefined {
  if (!order) return undefined;
  if (wetMassKg == null || wetMassKg <= 0) return `${formatMassKg(order.openKg)} left on ${order.code}`;
  if (wetMassKg < order.openKg) return `${formatMassKg(order.openKg - wetMassKg)} stays open on ${order.code}`;
  if (wetMassKg === order.openKg) return `Completes ${order.code}`;
  return `${formatMassKg(wetMassKg - order.openKg)} more than ${order.code} has open`;
}

/** What the bin keeps after this line takes its wet mass. */
export const binLeavesKg = (binWetKg: number, wetMassKg: number) => Math.max(0, binWetKg - wetMassKg);
