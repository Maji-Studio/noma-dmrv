import { emissionEntryCounts } from "@/lib/certification/emission-entry-rules";
import { loadDeliveryClaims } from "./delivery-removal-ownership";
import type { db, DbTransaction } from "@/db";
import type { OrgContext } from "@/lib/auth/server";
import type { CreditBatchLineageFacts } from "./credit-batch-lineage-types";
import type { AllocationDeliveryFact, AllocationManualFact } from "@/lib/certification/emission-allocation-facts";
import { buildAllocationManualFacts } from "@/lib/certification/emission-allocation-manual";
import { emissionDeliveryShares } from "@/lib/certification/emission-delivery-shares";
import { formatFacilityDate } from "@/lib/date-utils";
import { loadBiocharDeliveryTransportLegs } from "./biochar-delivery-transport";
import { listEmissionEntriesForBatches } from "./emission-entries";
import { getLatestTemplateObservations, getTemplateObservationsByIds } from "./removal-template-observations";
import { removalEntryOwner, isLiveEntryReservation } from "@/lib/certification/removal-emission-contributions";
import { loadFacilityEmissionEntryCarry } from "./emission-entry-carry";
import { listEmissionEntryDraftContenders, loadEmissionEntryReservations } from "./emission-entry-contenders";
import { requireOrgScope, type Executor } from "./utils";

/** `sliceDeliveryIds` adds deliveries a Removal's application slices reach outside batch lineage. */
export async function loadAllocationDeliveries(ctx: OrgContext,
  batches: { id: string; code: string; lineageFacts: CreditBatchLineageFacts }[], reader: Executor,
  timezone: string, sliceDeliveryIds: readonly string[] = [],
) {
  requireOrgScope(ctx);
  const loads = new Map<string, AllocationDeliveryFact["loads"]>();
  for (const batch of batches) {
    for (const share of emissionDeliveryShares(batch.lineageFacts.runForwards)) {
      const group = loads.get(share.id) ?? [];
      group.push({ creditBatchId: batch.id, code: batch.code, kg: share.exactWetMassKg === null ? null : Number(share.exactWetMassKg) });
      loads.set(share.id, group);
    }
  }
  const ids = [...new Set([...loads.keys(), ...sliceDeliveryIds])];
  const rows = await loadDeliveryClaims(ctx, ids, reader);
  const legs = await loadBiocharDeliveryTransportLegs(ctx, { deliveryIds: rows.map(({ row }) => row.id) }, reader);
  const byId = new Map(legs.map(leg => [leg.id, leg]));
  return rows.map(({ row, ...claim }) => {
    const leg = byId.get(row.id);
    return { ...claim,
      id: row.id, code: row.code, date: formatFacilityDate(row.deliveryDate, timezone),
      vehicleType: leg?.vehicleType ?? null,
      wetKg: leg?.loadMassKg ?? null, oneWayKm: leg && leg.distanceKm > 0 ? leg.distanceKm : null,
      loads: loads.get(row.id) ?? [] };
  });
}

/** Entries retain their recorded batch even while their template needs reconfirmation. */
export async function loadAllocationManualEntries(
  ctx: OrgContext, batches: readonly { id: string; removalTemplateId: string | null }[], facilityId: string, reader: typeof db | DbTransaction,
): Promise<AllocationManualFact[]> {
  requireOrgScope(ctx);
  const pins = new Map(batches.map(batch => [batch.id, batch.removalTemplateId]));
  const batchIds = [...pins.keys()];
  const entries = await listEmissionEntriesForBatches(ctx, batchIds, reader);
  if (!entries.length) return [];
  const [current, previous, carry, contenders, reservations] = await Promise.all([
    getLatestTemplateObservations(ctx, "isometric", [...new Set([...entries.map(entry => entry.removalTemplateId), ...batches.flatMap(batch => batch.removalTemplateId ?? [])])], reader),
    getTemplateObservationsByIds(ctx, entries.map(entry => entry.observationId), reader),
    loadFacilityEmissionEntryCarry(ctx, facilityId, reader, undefined, { ownedBatchIds: batchIds, includeClaimedBatchDrafts: true }),
    listEmissionEntryDraftContenders(ctx, batchIds, reader),
    loadEmissionEntryReservations(ctx, entries.flatMap(entry => entry.sendReservedBySubmissionId ? [entry.sendReservedBySubmissionId] : []), reader),
  ]);
  const byTemplate = new Map(current.map(observation => [observation.externalTemplateId, observation]));
  const nowMs = Date.now();
  const owners = new Map(entries.map(entry => {
    const carried = carry.entries.find(fact => fact.id === entry.id);
    const reservation = reservations.find(row => row.submissionId === entry.sendReservedBySubmissionId);
    const live = reservation && isLiveEntryReservation(reservation, nowMs);
    const fact = { ...entry, counts: true, evidenceDocumentIds: [], ...carried,
      reservedByRemovalId: carried?.reservedByRemovalId ?? (live ? reservation.removalId : null),
      reservationKnownInactive: carried?.reservationKnownInactive ?? (!entry.sendReservedBySubmissionId || !!reservation && !live),
    };
    const removalId = removalEntryOwner(fact, contenders) ?? carried?.carry.receiver?.removalId ??
      (entry.kind === "zero" && fact.reservationKnownInactive ? entry.confirmedForRemovalId : null);
    const receiverId = carried?.carryingBatch?.creditBatchId;
    const receiver = receiverId && byTemplate.get(pins.get(receiverId) ?? "");
    const stoppedOnReceiver = receiverId && (!receiver ||
      !emissionEntryCounts(carried.entryObservation, receiver, entry.componentId).counts);
    return [entry.id, { removalId, pending: !entry.sentByRemovalId,
      stoppedOnBatchId: stoppedOnReceiver ? receiverId : undefined,
      countingBatchId: carried?.waitingAfterClaim || stoppedOnReceiver ? null : receiverId ?? entry.creditBatchId }] as const;
  }));
  return buildAllocationManualFacts(entries, current, previous).map(entry => ({ ...entry, ...owners.get(entry.id) }));
}
