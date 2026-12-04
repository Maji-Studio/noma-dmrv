export interface DeliveryClaim {
  claimedBy: string | null;
  hasReservation: boolean;
  reservedBy: string | null;
}

export function deliveryTransportOwner(claim: DeliveryClaim, eligibleDraftIds: readonly string[]) {
  const drafts = [...new Set(eligibleDraftIds)];
  return claim.claimedBy ?? (claim.hasReservation ? claim.reservedBy : drafts.length === 1 ? drafts[0] : null);
}

export function deliveryDisposition(claim: DeliveryClaim, members: readonly string[], eligible: ReadonlySet<string>, removalId?: string | null) {
  // Each member previews the trip it would send first until a claim or live reservation settles it.
  // Only a member that can send it: a sent or deleting Removal never takes an unclaimed trip.
  if (removalId && members.includes(removalId) && eligible.has(removalId) && !claim.claimedBy && !claim.hasReservation) {
    return { ownerId: removalId, awaitingFirstSend: false };
  }
  const drafts = [...new Set(members.filter(id => eligible.has(id)))];
  return { ownerId: deliveryTransportOwner(claim, drafts),
    awaitingFirstSend: !claim.claimedBy && !claim.hasReservation && drafts.length > 1 };
}

export function compareCarryingBatches(a: { startDate: string; code: string; id: string }, b: typeof a) {
  return a.startDate.localeCompare(b.startDate) || a.code.localeCompare(b.code) || a.id.localeCompare(b.id);
}

/** Only batches both held by the Removal and present on the physical load can carry it. */
export function deliveryCarryingBatch<T extends { id: string; code: string; startDate: string }>(
  owner: { creditBatchIds: string[] } | undefined, loadedBatchIds: ReadonlySet<string>, batchById: ReadonlyMap<string, T>,
) {
  return owner?.creditBatchIds.filter(id => loadedBatchIds.has(id))
    .flatMap(id => batchById.get(id) ?? []).sort(compareCarryingBatches)[0];
}
