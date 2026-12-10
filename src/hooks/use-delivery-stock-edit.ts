"use client";

import type { DeliveryLine } from '@/db/schema';
import { useOutputStockHistory } from './use-output-stock';

type BinHistory = ReturnType<typeof useOutputStockHistory>['data'];

/** A saved delivery line's live draw in its bin's history: the latest one, never an original that was reversed. */
export function liveDeliveryMovement(history: BinHistory, lineId: string | undefined) {
  const reversed = new Set(history?.filter(entry => entry.kind === 'reversal').map(entry => entry.correctsMovementId));
  return history?.filter(entry => lineId && entry.deliveryLineId === lineId && entry.kind !== 'reversal' && !reversed.has(entry.id)).at(-1);
}

/** The current replacement, never the original or reversal, supplies edit readings and eligibility. */
export function useDeliveryStockEdit(line?: DeliveryLine) {
  const history = useOutputStockHistory(line?.storageLocationId ?? '', !!line);
  const movement = liveDeliveryMovement(history.data, line?.id);
  return { history, movement, editable: movement?.editLockedReason === null };
}
