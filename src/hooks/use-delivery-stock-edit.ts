"use client";

import type { DeliveryLine } from '@/db/schema';
import { useOutputStockHistory } from './use-output-stock';

/** The current replacement, never the original or reversal, supplies edit readings and eligibility. */
export function useDeliveryStockEdit(line?: DeliveryLine) {
  const history = useOutputStockHistory(line?.storageLocationId ?? '', !!line);
  const reversed = new Set(history.data?.filter(entry => entry.kind === 'reversal').map(entry => entry.correctsMovementId));
  const movement = history.data?.filter(entry => line && entry.deliveryLineId === line.id && entry.kind !== 'reversal' && !reversed.has(entry.id)).at(-1);
  return { history, movement, editable: movement?.editLockedReason === null };
}
