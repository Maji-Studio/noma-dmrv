/**
 * How a delivery save plans the draws on one bin, so each order's stock
 * preview plans the same way and returns the fingerprint the save checks.
 *
 * - A bin whose saved draws stay as they are: the new orders on it are planned
 *   in list order against today's stock (the saved draws stay posted).
 * - A bin where a saved draw changes or leaves the delivery (and it is not one
 *   saved order corrected on its own): the save reverses this delivery's draws
 *   on the bin and posts every requested line on it again, in list order. The
 *   preview takes that whole list, its own position and a saved draw to restore.
 */

/** One line of the save request as far as stock planning reads it. */
export interface DeliveryDrawRequest {
  id?: string;
  orderId: string;
  storageLocationId: string;
  deliveredWetMassKg: number;
  moisturePercent?: number;
  sources?: { layerId: string; moisturePercent: number }[];
  correctsMovementId?: string;
}

/** What each row of the form knows about its line. */
export interface DeliveryGroupRow {
  /** The saved line's id; none on a new order. */
  id?: string;
  storageLocationId: string;
  /** The line as the save will send it, once complete. */
  request: DeliveryDrawRequest | null;
  /** A saved line the operator edited (`savedLineEdited`); never set because the bin is posted again. */
  stockChanged: boolean;
}

export interface DeliveryDrawGroup {
  lines: DeliveryDrawRequest[];
  position: number;
  /** The saved draw the preview restores the bin's draws from, on a bin the save posts again. */
  restoreMovementId?: string;
}

type Reading = { layerId: string; moisturePercent: number };

/** A saved line's stock as saved: what the form compares an edit against. */
export interface SavedLineStock {
  deliveredWetMassKg: number;
  moistureContentPercent: number | null;
  /** The sub-bins and readings the form opened with (posted, or rebuilt from the draw's allocations). */
  openedSources: readonly Reading[] | null;
}

/** A saved line as the operator has it now. */
export interface LineStockDraft {
  wetMassKg: number;
  /** The single moisture field; null when empty. Ignored while the row shows sub-bin readings. */
  moisturePercent: number | null;
  /** The sub-bin readings, when the row shows them: null while incomplete. */
  sources?: readonly Reading[] | null;
  /** The operator ticked, reordered or typed a sub-bin reading. */
  readingsTouched?: boolean;
}

const sameReadings = (a: readonly Reading[] | null, b: readonly Reading[] | null) =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * Whether the operator changed a saved line's stock, as the save compares it
 * (delivery-output-writes): the date, the wet mass, the moisture, or sub-bin
 * readings they touched (compared as numbers, so "20.0" is 20). Only the
 * operator's own edits count: another order posting the bin again never makes
 * this line changed, so undoing the edit that caused it clears the repost.
 */
export function savedLineEdited(saved: SavedLineStock, draft: LineStockDraft, dateChanged: boolean): boolean {
  if (dateChanged || draft.wetMassKg !== saved.deliveredWetMassKg) return true;
  if (draft.sources !== undefined) {
    return !!draft.readingsTouched && (draft.sources === null || !sameReadings(draft.sources, saved.openedSources));
  }
  // An unknown saved moisture left empty is unchanged.
  return draft.moisturePercent !== saved.moistureContentPercent;
}

/**
 * True when the save reverses and posts again this delivery's draws on the bin:
 * a saved line on it was removed or edited (`savedLineEdited`), unless it is
 * the bin's one saved line, kept alone. A new order alone does not repost: it
 * is planned after the saved draws, as the save plans it.
 */
export function repostsBin(rows: readonly DeliveryGroupRow[], binId: string, savedLines: readonly { id: string; storageLocationId: string }[]): boolean {
  const saved = savedLines.filter(line => line.storageLocationId === binId);
  const onBin = rows.filter(row => row.storageLocationId === binId);
  const removed = saved.some(line => !rows.some(row => row.id === line.id));
  const changed = removed || onBin.some(row => row.id && row.stockChanged);
  const isolated = saved.length === 1 && onBin.length === 1 && onBin[0].id === saved[0].id;
  return changed && !isolated;
}

/**
 * The lines a row's preview plans with, or null when it previews alone: a
 * lone new order, a saved order corrected on its own, or a bin whose other
 * lines are not complete yet (the save cannot run until they are).
 */
export function deliveryDrawGroup(
  rows: readonly DeliveryGroupRow[],
  index: number,
  savedLines: readonly { id: string; storageLocationId: string }[],
  restoreMovementId: string | undefined,
): DeliveryDrawGroup | null {
  const own = rows[index];
  if (!own?.request || !own.storageLocationId) return null;
  const binId = own.storageLocationId;
  if (repostsBin(rows, binId, savedLines)) {
    const onBin = rows.filter(row => row.storageLocationId === binId);
    if (onBin.some(row => !row.request)) return null;
    const lines = onBin.map(row => row.request!);
    return { lines, position: onBin.indexOf(own), ...(restoreMovementId ? { restoreMovementId } : {}) };
  }
  if (own.id) return null;
  const fresh = rows.filter(row => !row.id && row.storageLocationId === binId && row.request);
  return fresh.length > 1 ? { lines: fresh.map(row => row.request!), position: fresh.indexOf(own) } : null;
}
