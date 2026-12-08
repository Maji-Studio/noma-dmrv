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

export type DeliveryOwnershipReason = "claimed" | "reserved" | "frozen" | "preview" | "soleDraft" | "awaitingFirstSend" | "none";

export interface HeldDeliveryTrip {
  deliveryId: string;
  deliveryCode: string;
  removalId: string;
  removalCode: string;
  reason: "claimed" | "reserved";
}

interface DeliveryOwner {
  ownerId: string | null;
  reason: DeliveryOwnershipReason;
}

function liveDeliveryOwner(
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
function countsForDeliveryPerspective(owner: DeliveryOwner, removalId: string | null | undefined) {
  if (removalId === undefined) return true;
  if (removalId === null) return !isHeldReason(owner.reason);
  return owner.ownerId === removalId;
}

export function isHeldReason(reason: DeliveryOwnershipReason): reason is HeldDeliveryTrip["reason"] {
  return reason === "claimed" || reason === "reserved";
}

/** A written attempt retains its counted set even if the current holder releases the trip. */
export function deliveryOwnership(
  claim: DeliveryClaim, members: readonly string[], eligible: ReadonlySet<string>,
  removalId?: string | null,
  frozen?: { deliveryId: string; byRemoval: ReadonlyMap<string, ReadonlySet<string> | null> },
) {
  const candidates = frozen ? new Set(members.filter(id => {
    const ids = frozen.byRemoval.get(id);
    return ids === undefined ? eligible.has(id) : ids?.has(frozen.deliveryId);
  })) : eligible;
  const frozenCount = removalId && frozen ? frozen.byRemoval.get(removalId)?.has(frozen.deliveryId) : undefined;
  const live = liveDeliveryOwner(claim, members, candidates, removalId);
  const owner = frozenCount && removalId && !(live.ownerId === removalId && isHeldReason(live.reason))
    ? { ownerId: removalId, reason: "frozen" as const } : live;
  const countsForRemoval = frozenCount ?? countsForDeliveryPerspective(owner, removalId);
  const excludedFromRemoval = !countsForRemoval;
  const member = !!removalId && members.includes(removalId);
  const heldReason = isHeldReason(owner.reason) ? owner.reason : undefined;
  const foreignHolder = heldReason && owner.ownerId && owner.ownerId !== removalId ? heldReason : undefined;
  return { ...owner, countsForRemoval, excludedFromRemoval,
    unallocated: excludedFromRemoval && member && frozenCount === undefined && !heldReason,
    knownZero: excludedFromRemoval && (!!foreignHolder || frozenCount === false),
    sentEarlier: excludedFromRemoval && foreignHolder === "claimed",
    holderReason: excludedFromRemoval && (member || removalId === null) ? foreignHolder : undefined,
    awaitingFirstSend: frozenCount !== false && owner.reason === "awaitingFirstSend",
    notHeld: frozenCount !== false && owner.reason === "none" && members.length === 0,
    noEligibleRemoval: frozenCount !== false && owner.reason === "none" && members.length > 0,
  };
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
