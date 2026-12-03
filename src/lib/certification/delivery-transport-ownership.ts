export interface DeliveryClaim {
  claimedBy: string | null;
  hasReservation: boolean;
  reservedBy: string | null;
}

export function deliveryTransportOwner(claim: DeliveryClaim, eligibleDraftIds: readonly string[]) {
  const drafts = [...new Set(eligibleDraftIds)];
  return claim.claimedBy ?? (claim.hasReservation ? claim.reservedBy : drafts.length === 1 ? drafts[0] : null);
}

export function compareCarryingBatches(a: { startDate: string; code: string; id: string }, b: typeof a) {
  return a.startDate.localeCompare(b.startDate) || a.code.localeCompare(b.code) || a.id.localeCompare(b.id);
}
