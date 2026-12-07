import { canTransferProductionReservation, isIsometricRemovalSubmission, type ProductionReservation } from "./production-reservation-policy";

export interface DeliveryClaim {
  claimedBy: string | null;
  hasReservation: boolean;
  reservedBy: string | null;
}

export function deliveryClaim(
  delivery: { transportClaimedByRemovalId: string | null; transportReservedBySubmissionId: string | null },
  reservation: ProductionReservation | null | undefined, now: number,
): DeliveryClaim {
  return {
    claimedBy: delivery.transportClaimedByRemovalId,
    hasReservation: !!delivery.transportReservedBySubmissionId && !canTransferProductionReservation(reservation ?? undefined, now),
    reservedBy: reservation && isIsometricRemovalSubmission(reservation) ? reservation.localEntityId : null,
  };
}

export type DeliveryOwnershipReason = "claimed" | "reserved" | "preview" | "soleDraft" | "awaitingFirstSend" | "none";

export interface HeldDeliveryTrip {
  deliveryId: string;
  removalId: string;
  removalCode: string;
  reason: "claimed" | "reserved";
}

export interface DeliveryOwner {
  ownerId: string | null;
  reason: DeliveryOwnershipReason;
}

export function deliveryDisposition(
  claim: DeliveryClaim, members: readonly string[], eligible: ReadonlySet<string>, removalId?: string | null,
): DeliveryOwner {
  if (claim.claimedBy) return { ownerId: claim.claimedBy, reason: "claimed" };
  if (claim.hasReservation) return { ownerId: claim.reservedBy, reason: "reserved" };
  if (removalId && members.includes(removalId) && eligible.has(removalId)) return { ownerId: removalId, reason: "preview" };
  const drafts = [...new Set(members.filter(id => eligible.has(id)))];
  if (drafts.length === 1) return { ownerId: drafts[0], reason: "soleDraft" };
  return { ownerId: null, reason: drafts.length ? "awaitingFirstSend" : "none" };
}

/** Undefined requests the physical record. Null previews a Removal before it has an ID. */
export function countsForDeliveryPerspective(owner: DeliveryOwner, removalId: string | null | undefined) {
  if (removalId === undefined) return true;
  if (removalId === null) return owner.reason !== "claimed" && owner.reason !== "reserved";
  return owner.ownerId === removalId;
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
